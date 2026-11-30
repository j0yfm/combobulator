/**
 * Play DSP kernel (DSP_NOTES §3).
 *
 * Two read heads: H (current) and F (fading). Every discontinuous move of the
 * read position (seek, restart, loop wrap, reverse, start after stop) copies H
 * into F and moves H, then equal-power crossfades F → H over the X-fade time.
 * Reads use 4-point Hermite interpolation. Position is in source frames
 * (double precision); the source sample rate may differ from the engine's
 * (rate is scaled by sourceRate / engineRate, so no resampling copy is made).
 *
 * Scrubbing: between scrub-start and scrub-end, H follows the requested
 * position through a ~12 ms one-pole, so dragging produces continuous
 * tape-like sound at the drag speed (audible even while paused).
 */
import type { AudioAssetView, DspKernel, KernelInitContext, ModuleCommand, ProcessBlock, TelemetrySink } from '../../../types/dsp.ts';
import type { JsonValue } from '../../../types/common.ts';
import { PLAY_TELEMETRY } from './descriptor.ts';

const P_GAIN = 0;
const P_SPEED = 1;
const P_REVERSE = 2;
const P_LOOP = 3;
const P_START = 4;
const P_LOOP_START = 5;
const P_LOOP_END = 6;
const P_XFADE = 7;
const P_SCAN = 8;

const GATE_MS = 6;
const SCRUB_TAU_MS = 12;
const MIN_LOOP_MS = 2;

function hermite(d: Float32Array, frames: number, x: number): number {
  const i = Math.floor(x);
  const t = x - i;
  const xm1 = i - 1 >= 0 && i - 1 < frames ? d[i - 1]! : 0;
  const x0 = i >= 0 && i < frames ? d[i]! : 0;
  const x1 = i + 1 >= 0 && i + 1 < frames ? d[i + 1]! : 0;
  const x2 = i + 2 >= 0 && i + 2 < frames ? d[i + 2]! : 0;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

export class PlayKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sr = 48000;
  #lanes = 2;
  #asset: AudioAssetView | null = null;
  #rateScale = 1;
  // Heads
  #pos = 0; // H position (source frames)
  #fpos = 0; // F position
  #fadeLeft = 0;
  #fadeLen = 1;
  #fdir = 1;
  // Transport
  #playing = false;
  #gate = 0; // 0..1 transport fade
  #gateStep = 1;
  #dir = 1;
  #pendingJump = -1; // target position in source frames, applied at the next quantum
  #stopAfterFade = false;
  #scrubbing = false;
  #scrubTarget = 0;
  #scrubCoef = 0.99;
  #emittedStop = false;

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#gateStep = 1 / Math.max(1, (GATE_MS / 1000) * ctx.sampleRate);
    this.#scrubCoef = Math.exp(-1 / ((SCRUB_TAU_MS / 1000) * ctx.sampleRate));
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#lanes = ctx.channels;
  }

  reset(): void {
    this.#playing = false;
    this.#gate = 0;
    this.#fadeLeft = 0;
    this.#scrubbing = false;
    this.#pendingJump = -1;
  }

  attachAsset(_slot: string, asset: AudioAssetView | null): void {
    this.#asset = asset;
    this.#rateScale = asset ? asset.sampleRate / this.#sr : 1;
    this.#fadeLeft = 0;
    if (asset) {
      this.#pos = Math.min(this.#pos, asset.frames - 1);
      // A newly attached file starts playing from the start position.
      this.#playing = true;
      this.#pendingJump = -2; // "go to start" once parameters are known
    } else {
      this.#playing = false;
      this.#gate = 0;
    }
  }

  handleCommand(cmd: ModuleCommand): void {
    const frames = this.#asset?.frames ?? 0;
    switch (cmd.name) {
      case 'play':
        if (!this.#playing) {
          this.#playing = true;
          this.#stopAfterFade = false;
          if (this.#emittedStop) this.#pendingJump = -2; // finished: start again from the start position
          this.#emittedStop = false;
        }
        return;
      case 'pause':
        this.#playing = false;
        this.#stopAfterFade = false;
        return;
      case 'stop':
        this.#playing = false;
        this.#stopAfterFade = true; // return to the start position after the fade-out
        return;
      case 'restart':
        this.#playing = true;
        this.#emittedStop = false;
        this.#pendingJump = -2;
        return;
      case 'seek': {
        const f = cmd.args[0] ?? 0;
        this.#pendingJump = Math.max(0, Math.min(1, f)) * Math.max(0, frames - 1);
        return;
      }
      case 'scrub-start':
        this.#scrubbing = true;
        this.#scrubTarget = this.#pos;
        return;
      case 'scrub': {
        const f = cmd.args[0] ?? 0;
        this.#scrubTarget = Math.max(0, Math.min(1, f)) * Math.max(0, frames - 1);
        if (!this.#scrubbing) {
          this.#scrubbing = true;
        }
        return;
      }
      case 'scrub-end':
        this.#scrubbing = false;
        return;
    }
  }

  /** Start a crossfaded jump of H to `target` (source frames). */
  #jump(target: number, fadeSamples: number): void {
    this.#fpos = this.#pos;
    this.#fdir = this.#dir;
    this.#fadeLeft = Math.max(1, Math.round(fadeSamples));
    this.#fadeLen = this.#fadeLeft;
    this.#pos = target;
  }

  process(block: ProcessBlock): void {
    const out = block.outputs[0];
    if (!out) return;
    const frames = block.frames;
    for (let l = 0; l < out.channels; l++) out.data[l]!.fill(0, 0, frames);
    const a = this.#asset;
    if (!a || a.frames < 4) return;

    const p = block.params;
    const total = a.frames;
    const maxPos = total - 1;
    const loopOn = p.value(P_LOOP) >= 0.5;
    let ls = p.value(P_LOOP_START) * maxPos;
    let le = p.value(P_LOOP_END) * maxPos;
    if (le < ls) [ls, le] = [le, ls];
    const minLoop = (MIN_LOOP_MS / 1000) * a.sampleRate;
    const loopValid = loopOn && le - ls >= minLoop;
    const xfadeSrc = (p.value(P_XFADE) / 1000) * this.#sr; // in output samples
    const startPos = p.value(P_START) * maxPos;

    // Direction change: crossfade from the old direction to the new.
    const dir = p.value(P_REVERSE) >= 0.5 ? -1 : 1;
    if (dir !== this.#dir) {
      this.#fpos = this.#pos;
      this.#fdir = this.#dir;
      this.#fadeLeft = this.#fadeLen = Math.max(1, Math.round(xfadeSrc));
      this.#dir = dir;
    }

    // Pending jumps from commands.
    if (this.#pendingJump !== -1) {
      let target = this.#pendingJump === -2 ? startPos : this.#pendingJump;
      if (this.#pendingJump === -2 && dir < 0 && !loopValid && target <= 0) target = maxPos; // reverse from the very start → play from the end
      if (this.#gate === 0) {
        this.#pos = target; // silent: no need to crossfade
        this.#fadeLeft = 0;
      } else {
        this.#jump(target, xfadeSrc);
      }
      this.#pendingJump = -1;
    }

    const speed = p.buffer(P_SPEED);
    const scan = p.buffer(P_SCAN);
    const gainBuf = p.buffer(P_GAIN);
    const lanes = Math.min(out.channels, this.#lanes);
    const chans = a.channels;
    const scale = this.#rateScale;
    const gateTarget = this.#playing || this.#scrubbing ? 1 : 0;

    for (let i = 0; i < frames; i++) {
      // Transport gate.
      if (this.#gate !== gateTarget) {
        this.#gate = gateTarget > this.#gate ? Math.min(1, this.#gate + this.#gateStep) : Math.max(0, this.#gate - this.#gateStep);
        if (this.#gate === 0 && this.#stopAfterFade) {
          this.#stopAfterFade = false;
          this.#pos = startPos;
          this.#fadeLeft = 0;
        }
      }
      const g = this.#gate;
      if (g === 0) continue;

      // Read (with scan offset), crossfading the fading head.
      const off = scan[i]! * total;
      let rp = this.#pos + off;
      if (loopValid || rp < 0 || rp >= total) rp = ((rp % total) + total) % total;
      const db = gainBuf[i]!;
      const level = (db <= -60 ? 0 : Math.pow(10, db / 20)) * g;
      let wH = 1;
      let wF = 0;
      let fp = 0;
      if (this.#fadeLeft > 0) {
        const t = 1 - this.#fadeLeft / this.#fadeLen;
        wH = Math.sin((t * Math.PI) / 2);
        wF = Math.cos((t * Math.PI) / 2);
        // The fading head is not wrapped: past the end of the file it reads silence, so a
        // loop that ends at the end of the file fades out and in (a short dip, never a click).
        fp = this.#fpos + off;
        this.#fadeLeft--;
      }
      for (let l = 0; l < lanes; l++) {
        const d = a.data[l % chans]!;
        let s = hermite(d, total, rp) * wH;
        if (wF > 0) s += hermite(d, total, fp) * wF;
        out.data[l]![i] = s * level;
      }
      // Advance heads.
      if (this.#scrubbing) {
        this.#pos = this.#scrubTarget + (this.#pos - this.#scrubTarget) * this.#scrubCoef;
      } else if (this.#playing || g > 0) {
        const rate = speed[i]! * scale;
        this.#pos += rate * this.#dir;
        if (this.#fadeLeft > 0) this.#fpos += rate * this.#fdir;

        if (loopValid) {
          const loopLen = le - ls;
          // Crossfade no longer than half the loop's duration at the current rate.
          const fade = Math.min(xfadeSrc, (loopLen / Math.max(1e-6, Math.abs(rate))) * 0.5);
          if (this.#dir > 0 && this.#pos >= le) {
            this.#jump(ls + ((this.#pos - le) % loopLen), fade);
            block.emit.emit('loop-wrap', i, 1);
          } else if (this.#dir < 0 && this.#pos < ls) {
            this.#jump(le - ((ls - this.#pos) % loopLen), fade);
            block.emit.emit('loop-wrap', i, -1);
          }
          // A head before the loop (in its direction of travel) simply plays into it;
          // one past the loop's far edge wraps back inside on the branch above.
        } else if (this.#pos >= total || this.#pos < 0) {
          // End of file without looping: stop and fade.
          this.#pos = this.#pos < 0 ? 0 : maxPos;
          if (this.#playing) {
            this.#playing = false;
            this.#emittedStop = true;
            block.emit.emit('play-stop', i, 0);
          }
        }
      }

    }
  }

  writeTelemetry(sink: TelemetrySink): void {
    const total = this.#asset?.frames ?? 0;
    sink.scalar(PLAY_TELEMETRY.position, total > 1 ? Math.max(0, Math.min(1, this.#pos / (total - 1))) : 0);
    sink.scalar(PLAY_TELEMETRY.playing, this.#playing ? 1 : 0);
    sink.scalar(PLAY_TELEMETRY.loaded, this.#asset ? 1 : 0);
  }

  serializeState(): JsonValue {
    const total = this.#asset?.frames ?? 0;
    return { position: total > 1 ? this.#pos / (total - 1) : 0, playing: this.#playing };
  }

  restoreState(state: JsonValue): void {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return;
    if (typeof state['playing'] === 'boolean') this.#playing = state['playing'];
  }
}

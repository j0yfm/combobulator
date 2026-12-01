/**
 * Modulation runtime (audio thread; ARCHITECTURE §7). A self-contained
 * subsystem: it knows nothing about audio connections, module DSP or the UI.
 * The engine drives it through ModulationHost and three calls:
 *
 *   apply(plan, hosts)   new graph revision: reuse instances by connection ID,
 *                        create new ones (fading in), fade out removed ones
 *   update(id, conn)     live settings edit (amount, polarity, mapping…), state kept
 *   run(frames)          once per render quantum, before any audio kernel:
 *                          1. clear every destination accumulator
 *                          2. for each modulator in modulation-graph order:
 *                               resolve its own parameters (already modulated by
 *                               upstream modulators this quantum), beginStep, then
 *                               tick each of its connection instances and add the
 *                               shaped contribution to the destination accumulator
 *
 * Polyadic: every connection owns a ModulatorKernel instance state (phase,
 * PRNG, trajectory, envelope) plus its own smoothing state, fade gain and
 * resolved mapping. Source parameters are shared: they are read once per step
 * in beginStep. A source connected to five destinations runs five trajectories.
 *
 * Real-time: no allocation in run(); per connection per quantum one tick plus a
 * few multiply-adds. Destinations read the accumulators through ModuleParams,
 * which interpolates audio-rate parameters across the quantum.
 */
import type { CompiledGraph } from '../../types/graph.ts';
import type { ModConnection, ModControlStep, ModInstanceSettings, ModPolarity, ModulatorKernel } from '../../types/modulation.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import type { ModuleParams } from '../runtime/ModuleParams.ts';
import type { EventReader } from '../../types/events.ts';
import type { JsonObject } from '../../types/common.ts';
import type { ProcessBlock } from '../../types/dsp.ts';
import { absoluteTarget, curveCode, mappingSpace, scaleShaped, shapeSource, SPACE_LIN, SPACE_NORM, SPACE_OCT, SPACE_PARAM } from '../../core/modulation/math.ts';

/** What the runtime needs from an engine module. */
export interface ModHostModule {
  readonly id: string;
  readonly type: string;
  readonly seed: number;
  /** Current parameter object (may be replaced when the module's config changes). */
  readonly params: ModuleParams;
  /** 0 = active, 1 = bypassed (crossfading in between). */
  readonly bypassAmount: number;
  /** Module configuration (Peak: which module's events it listens to). */
  readonly config: Readonly<JsonObject>;
}

export interface ModulationHost {
  readonly sampleRate: number;
  createModulator(type: string): ModulatorKernel<unknown> | null;
  /** A modulator kernel threw or produced a non-finite value; it is silenced. */
  onFault(moduleId: string, message: string): void;
}

const FADE_MS = 20;
/** Preview values kept per source between telemetry reports (one per quantum). */
const HIST = 64;

const NO_EVENTS: EventReader = { count: 0, kind: () => '', offset: () => 0, value: () => 0 } as unknown as EventReader;

class Source {
  id: string;
  type: string;
  kernel: ModulatorKernel<unknown>;
  host: ModHostModule;
  step: ModControlStep;
  conns: Conn[] = [];
  faulted = false;
  native: ModPolarity;
  /**
   * The source's own preview instance: a trajectory nobody is connected to, so the
   * UI can show what the source does (and what a new connection would get).
   */
  preview: unknown;
  hist = new Float32Array(HIST);
  histCount = 0;
  stats = new Float32Array(4);
  /** Module whose events this source receives (config.listen), and which kind ('' = any). */
  listen = '';
  listenEvent = '';
  constructor(host: ModHostModule, kernel: ModulatorKernel<unknown>, sampleRate: number) {
    this.id = host.id;
    this.type = host.type;
    this.kernel = kernel;
    this.host = host;
    this.native = kernel.nativePolarity;
    this.step = { frames: 0, sampleRate, currentFrame: 0, params: host.params, events: NO_EVENTS };
  }
}

class Conn {
  id: string;
  c!: ModConnection;
  src: Source | null;
  target: ModHostModule;
  paramIndex: number;
  spec!: ParamSpec;
  state: unknown;
  // Resolved settings
  space = SPACE_PARAM;
  span = 1;
  curve = 0;
  curveParam = 0;
  absolute = false;
  rmin = -Infinity;
  rmax = Infinity;
  absLo = 0;
  absHi = 1;
  weight = 1;
  smoothCoef = 0;
  enabled = true;
  // Per-instance state owned by the runtime
  y = 0; // smoothed contribution (relative: in space units; absolute: normalised target)
  primed = false;
  gain = 0; // fade gain 0..1
  gainTarget = 1;
  gainStep = 1;
  dying = false;
  /** Last reported value (units of the span, × fade gain), for the UI. */
  shown = 0;
  // Channel scope (M6): selected lanes, optionally an independent instance per lane.
  scoped = false;
  perLane = false;
  mask = new Uint8Array(32);
  laneStates: unknown[] = [];
  laneY = new Float64Array(32);
  lanePrimed = new Uint8Array(32);
  /** Last native source value of this instance (before shaping). */
  raw = 0;

  constructor(id: string, src: Source, target: ModHostModule, paramIndex: number) {
    this.id = id;
    this.src = src;
    this.target = target;
    this.paramIndex = paramIndex;
  }
}

export class ModulationRuntime {
  #host: ModulationHost;
  #sources = new Map<string, Source>();
  #order: Source[] = [];
  #conns: Conn[] = []; // live in plan order, then dying
  #planConns: Conn[] = []; // live only, plan order (telemetry index)
  #targets: ModHostModule[] = []; // modules whose accumulators are cleared each quantum
  #frames = 128;
  #currentFrame = 0;

  constructor(host: ModulationHost) {
    this.#host = host;
  }

  get connectionCount(): number {
    return this.#planConns.length;
  }
  get activeInstanceCount(): number {
    return this.#conns.length;
  }

  /**
   * Apply a compiled plan. `hosts` is parallel to plan.modules. Instances are
   * reused by connection ID (state kept); new connections fade in, removed ones
   * fade out from their last value.
   */
  apply(plan: CompiledGraph, hosts: readonly ModHostModule[]): void {
    // Sources (modulator modules), in modulation-graph order.
    const nextSources = new Map<string, Source>();
    const order: Source[] = [];
    for (const idx of plan.modSourceOrder) {
      const h = hosts[idx];
      if (!h) continue;
      let s = this.#sources.get(h.id);
      if (s && s.type !== h.type) s = undefined;
      if (!s) {
        const k = this.#host.createModulator(h.type);
        if (!k) {
          this.#host.onFault(h.id, `No modulator kernel for "${h.type}"`);
          continue;
        }
        s = new Source(h, k, this.#host.sampleRate);
        try {
          k.init({ sampleRate: this.#host.sampleRate, maxFrames: this.#frames, channels: 1, seed: h.seed as never, layout: h.params.layout, config: h.config });
          s.preview = k.createConnectionState(((h.seed ^ 0x5bd1e995) >>> 0) as never, 0, { phase: 0, rateScale: 1 });
        } catch (e) {
          s.faulted = true;
          this.#host.onFault(h.id, `Modulator init failed: ${(e as Error).message}`);
        }
      }
      s.host = h;
      s.listen = typeof h.config['listen'] === 'string' ? (h.config['listen'] as string) : '';
      s.listenEvent = typeof h.config['listenEvent'] === 'string' ? (h.config['listenEvent'] as string) : '';
      try {
        s.kernel.configure({ sampleRate: this.#host.sampleRate, maxFrames: this.#frames, channels: 1, seed: h.seed as never, layout: h.params.layout, config: h.config });
      } catch {
        /* reported on the first tick */
      }
      s.step.params = h.params;
      s.conns = [];
      nextSources.set(h.id, s);
      order.push(s);
    }

    // Connections.
    const prev = new Map(this.#conns.filter((c) => !c.dying).map((c) => [c.id, c]));
    const live: Conn[] = [];
    const fadeStep = this.#frames / Math.max(1, (FADE_MS / 1000) * this.#host.sampleRate);
    for (const cc of plan.modConnections) {
      const src = nextSources.get(hosts[cc.sourceModule]?.id ?? '');
      const target = hosts[cc.targetModule];
      if (!src || !target) continue;
      let conn = prev.get(cc.connection.id);
      const settings: ModInstanceSettings = { phase: cc.connection.phase, rateScale: cc.connection.rateScale };
      if (conn && (conn.src !== src || conn.target.id !== target.id || conn.paramIndex !== cc.targetParam || conn.state === undefined)) conn = undefined;
      if (conn) {
        prev.delete(conn.id);
        conn.target = target;
      } else {
        conn = new Conn(cc.connection.id, src, target, cc.targetParam);
        conn.state = src.kernel.createConnectionState(cc.connection.seed as never, 0, settings);
        conn.gain = 0;
      }
      conn.gainStep = fadeStep;
      this.#configure(conn, cc.connection);
      src.conns.push(conn);
      live.push(conn);
    }
    // Removed connections fade out with their last value.
    const dying: Conn[] = [];
    for (const c of this.#conns) {
      if (c.dying || prev.has(c.id)) {
        if (!hosts.some((h) => h && h.id === c.target.id)) continue; // destination gone: nothing to fade
        c.dying = true;
        c.gainTarget = 0;
        c.gainStep = fadeStep;
        c.src = c.src && nextSources.get(c.src.id) === c.src ? c.src : null;
        const h = hosts.find((x) => x && x.id === c.target.id)!;
        c.target = h;
        dying.push(c);
      }
    }
    this.#sources = nextSources;
    this.#order = order;
    this.#planConns = live;
    this.#conns = [...live, ...dying];
    this.#refreshTargets(hosts);
  }

  /** Live edit of one connection's settings (no recompilation; instance state kept). */
  update(conn: ModConnection): boolean {
    const c = this.#planConns.find((x) => x.id === conn.id);
    if (!c) return false;
    const wasScoped = c.scoped;
    this.#configure(c, conn);
    if (wasScoped !== c.scoped || c.scoped) this.#refreshLaneTargets();
    return true;
  }

  #configure(c: Conn, conn: ModConnection): void {
    c.c = conn;
    const spec = c.target.params.layout.specs[c.paramIndex]!;
    c.spec = spec;
    // Channel scope: only for parameters the destination's kernel reads per lane.
    const laneCapable = c.target.params.laneCapable[c.paramIndex] === 1;
    const lanes = conn.lanes ?? null;
    c.scoped = laneCapable && (conn.perChannel || (lanes !== null && lanes.length > 0));
    c.mask.fill(lanes && lanes.length ? 0 : 1);
    if (lanes) for (const l of lanes) if (l >= 0 && l < 32) c.mask[l] = 1;
    const perLane = c.scoped && conn.perChannel;
    if (perLane && (!c.perLane || c.laneStates.length === 0) && c.src) {
      const settings: ModInstanceSettings = { phase: conn.phase, rateScale: conn.rateScale };
      c.laneStates = Array.from({ length: 32 }, (_, l) => c.src!.kernel.createConnectionState(((conn.seed ^ Math.imul(l + 1, 0x9e3779b1)) >>> 0) as never, l, settings));
      c.lanePrimed.fill(0);
    }
    if (!perLane) c.laneStates = [];
    c.perLane = perLane;
    const { space, span } = mappingSpace(spec, conn.mapping);
    c.space = space;
    c.span = span;
    const cv = curveCode(conn.curve);
    c.curve = cv.code;
    c.curveParam = cv.param;
    c.absolute = conn.mode === 'absolute';
    c.rmin = conn.rangeMin ?? -Infinity;
    c.rmax = conn.rangeMax ?? Infinity;
    c.absLo = conn.rangeMin ?? 0;
    c.absHi = conn.rangeMax ?? 1;
    c.weight = Math.min(1, Math.abs(conn.amount));
    c.smoothCoef = conn.smoothingMs > 0 ? Math.exp(-(this.#frames / this.#host.sampleRate) / (conn.smoothingMs / 1000)) : 0;
    if (c.enabled !== conn.enabled || !c.dying) c.gainTarget = conn.enabled ? 1 : 0;
    c.enabled = conn.enabled;
    if (c.src && c.state !== undefined) {
      try {
        c.src.kernel.configureConnection?.(c.state, { phase: conn.phase, rateScale: conn.rateScale });
      } catch {
        /* reported on the next tick if the kernel is broken */
      }
    }
  }

  #refreshTargets(hosts: readonly ModHostModule[]): void {
    for (const h of hosts) if (h) h.params.modTargeted.fill(0);
    const set = new Set<ModHostModule>();
    for (const c of this.#conns) {
      c.target.params.modTargeted[c.paramIndex] = 1;
      set.add(c.target);
    }
    this.#targets = [...set];
    this.#refreshLaneTargets();
  }

  /** Tell each destination which of its parameters receive channel-scoped modulation (allocates lane slots). */
  #refreshLaneTargets(): void {
    const per = new Map<ModHostModule, number[]>();
    for (const c of this.#conns) {
      if (!per.has(c.target)) per.set(c.target, []);
      if (c.scoped) per.get(c.target)!.push(c.paramIndex);
    }
    for (const t of this.#laneTargets) if (!per.has(t)) t.params.setLaneModTargets([]);
    for (const [t, idx] of per) t.params.setLaneModTargets(idx);
    this.#laneTargets = new Set(per.keys());
  }
  #laneTargets = new Set<ModHostModule>();

  /** Module command for a modulator (Peak's trigger). Returns false if `id` isn't a source. */
  command(id: string, name: string, args: readonly number[]): boolean {
    const s = this.#sources.get(id);
    if (!s) return false;
    s.kernel.handleCommand?.(name, args);
    return true;
  }

  /** Reset every instance (panic/reset). */
  reset(): void {
    for (const s of this.#sources.values()) if (s.preview !== undefined) s.kernel.resetConnectionState(s.preview, ((s.host.seed ^ 0x5bd1e995) >>> 0) as never);
    for (const c of this.#conns) {
      if (c.src && c.state !== undefined) c.src.kernel.resetConnectionState(c.state, c.c.seed as never);
      if (c.src) for (let l = 0; l < c.laneStates.length; l++) c.src.kernel.resetConnectionState(c.laneStates[l], ((c.c.seed ^ Math.imul(l + 1, 0x9e3779b1)) >>> 0) as never);
      c.y = 0;
      c.primed = false;
      c.lanePrimed.fill(0);
    }
  }

  /** Evaluate the modulation graph for one quantum (allocation-free). */
  run(frames: number, currentFrame: number): void {
    this.#frames = frames;
    this.#currentFrame = currentFrame;
    const targets = this.#targets;
    for (let i = 0; i < targets.length; i++) targets[i]!.params.clearModulation();

    let removed = false;
    const order = this.#order;
    for (let si = 0; si < order.length; si++) {
      const s = order[si]!;
      const params = s.host.params;
      params.update(frames); // the source's own parameters, including modulation from upstream sources
      s.step.params = params;
      s.step.frames = frames;
      s.step.currentFrame = currentFrame;
      if (!s.faulted) {
        try {
          s.kernel.beginStep(s.step);
          s.native = s.kernel.nativePolarity; // may follow a parameter (Control's polarity)
          if (s.preview !== undefined) {
            const pv = s.kernel.tickConnection(s.preview, s.step);
            if (s.histCount < HIST) s.hist[s.histCount++] = pv - pv === 0 ? pv : 0;
          }
        } catch (e) {
          this.#fault(s, `beginStep threw: ${(e as Error).message}`);
        }
      }
      const active = 1 - s.host.bypassAmount;
      const conns = s.conns;
      for (let k = 0; k < conns.length; k++) {
        const c = conns[k]!;
        let v = 0;
        if (!s.faulted) {
          try {
            v = s.kernel.tickConnection(c.state, s.step);
          } catch (e) {
            this.#fault(s, `tick threw: ${(e as Error).message}`);
          }
          if (v - v !== 0) {
            this.#fault(s, 'produced a non-finite value');
            v = 0;
          }
        }
        c.raw = v;
        if (c.scoped) this.#contributeScoped(c, s, v, active);
        else this.#contribute(c, v, active, s.native);
      }
    }
    // Dying connections: fade out their last value (their source may be gone).
    const all = this.#conns;
    for (let i = this.#planConns.length; i < all.length; i++) {
      const c = all[i]!;
      this.#advanceGain(c);
      this.#write(c);
      if (c.gain <= 0) removed = true;
    }
    if (removed) {
      this.#conns = all.filter((c) => !(c.dying && c.gain <= 0));
      const set = new Set<ModHostModule>();
      for (const t of this.#targets) t.params.modTargeted.fill(0);
      for (const c of this.#conns) {
        c.target.params.modTargeted[c.paramIndex] = 1;
        set.add(c.target);
      }
      this.#targets = [...set];
    }
  }

  #fault(s: Source, message: string): void {
    if (s.faulted) return;
    s.faulted = true;
    this.#host.onFault(s.id, `Modulator ${message}`);
  }

  #advanceGain(c: Conn): void {
    if (c.gain < c.gainTarget) c.gain = Math.min(c.gainTarget, c.gain + c.gainStep);
    else if (c.gain > c.gainTarget) c.gain = Math.max(c.gainTarget, c.gain - c.gainStep);
  }

  /** Shape, scale, smooth and accumulate one connection's value. */
  #contribute(c: Conn, v: number, active: number, native: ModPolarity): void {
    const conn = c.c;
    const s = shapeSource(v, native, conn.polarity, conn.invert, c.curve, c.curveParam);
    let x: number;
    if (c.absolute) x = absoluteTarget(s, conn.polarity, c.absLo, c.absHi);
    else x = scaleShaped(s, conn.amount, conn.offset, c.rmin, c.rmax) * c.span;
    if (!c.primed) {
      c.y = x;
      c.primed = true;
    } else c.y = c.smoothCoef > 0 ? x + (c.y - x) * c.smoothCoef : x;
    c.gainTarget = c.enabled && !c.dying ? 1 : 0;
    this.#advanceGain(c);
    this.#write(c, active);
  }

  /** Channel-scoped connection: selected lanes only; with perLane, each lane ticks its own instance. */
  #contributeScoped(c: Conn, s: Source, shared: number, active: number): void {
    const conn = c.c;
    c.gainTarget = c.enabled && !c.dying ? 1 : 0;
    this.#advanceGain(c);
    const L = Math.min(c.target.params.lanes, 32);
    let first = true;
    for (let l = 0; l < L; l++) {
      if (c.mask[l] === 0) continue;
      let v = shared;
      if (c.perLane && !s.faulted) {
        try {
          v = s.kernel.tickConnection(c.laneStates[l], s.step);
        } catch (e) {
          this.#fault(s, `tick threw: ${(e as Error).message}`);
        }
        if (v - v !== 0) v = 0;
      }
      const sh = shapeSource(v, s.native, conn.polarity, conn.invert, c.curve, c.curveParam);
      const x = c.absolute ? absoluteTarget(sh, conn.polarity, c.absLo, c.absHi) : scaleShaped(sh, conn.amount, conn.offset, c.rmin, c.rmax) * c.span;
      if (!c.lanePrimed[l]) {
        c.laneY[l] = x;
        c.lanePrimed[l] = 1;
      } else c.laneY[l] = c.smoothCoef > 0 ? x + (c.laneY[l]! - x) * c.smoothCoef : x;
      if (first) {
        c.y = c.laneY[l]!;
        first = false;
      }
      this.#writeLane(c, l, c.laneY[l]!, active);
    }
    c.shown = c.absolute ? c.y * c.gain : c.span !== 0 ? (c.y * c.gain) / c.span : 0;
  }

  #writeLane(c: Conn, lane: number, y: number, active: number): void {
    const p = c.target.params;
    const slot = p.laneSlotOf[c.paramIndex]!;
    if (slot < 0) return;
    const j = slot * 32 + lane;
    const g = c.gain * active;
    if (c.absolute) {
      const w = c.weight * g;
      p.laneAbsSum[j] = p.laneAbsSum[j]! + w * y;
      p.laneAbsW[j] = p.laneAbsW[j]! + w;
      return;
    }
    const val = y * g;
    if (val === 0) return;
    switch (c.space) {
      case SPACE_PARAM:
        p.laneContrib[j] = p.laneContrib[j]! + val;
        break;
      case SPACE_NORM:
        p.laneNorm[j] = p.laneNorm[j]! + val;
        break;
      case SPACE_LIN:
        p.laneLin[j] = p.laneLin[j]! + val;
        break;
      case SPACE_OCT:
        p.laneOct[j] = p.laneOct[j]! + val;
        break;
    }
  }

  #write(c: Conn, active = 1): void {
    if (c.scoped) {
      // Fading out (dying): keep writing the last per-lane values with the fade gain.
      const L = Math.min(c.target.params.lanes, 32);
      for (let l = 0; l < L; l++) if (c.mask[l]) this.#writeLane(c, l, c.laneY[l]!, active);
      return;
    }
    const g = c.gain * active;
    const p = c.target.params;
    const i = c.paramIndex;
    if (c.absolute) {
      const w = c.weight * g;
      p.absSum[i] = p.absSum[i]! + w * c.y;
      p.absW[i] = p.absW[i]! + w;
      c.shown = c.y * g;
      return;
    }
    const val = c.y * g;
    c.shown = c.span !== 0 ? val / c.span : 0;
    if (val === 0) return;
    switch (c.space) {
      case SPACE_PARAM:
        p.contrib[i] = p.contrib[i]! + val;
        break;
      case SPACE_NORM:
        p.accNorm[i] = p.accNorm[i]! + val;
        break;
      case SPACE_LIN:
        p.accLin[i] = p.accLin[i]! + val;
        break;
      case SPACE_OCT:
        p.accOct[i] = p.accOct[i]! + val;
        break;
    }
  }

  /** Audio sidechain of a modulator (Peak's trigger input), called from the audio pass. */
  processSidechain(id: string, block: ProcessBlock): void {
    const s = this.#sources.get(id);
    if (!s || s.faulted || !s.kernel.processSidechain) return;
    try {
      s.kernel.processSidechain(block);
    } catch (e) {
      this.#fault(s, `sidechain threw: ${(e as Error).message}`);
    }
  }

  /** Events a module emitted this quantum: delivered to every source listening to it (they act next quantum). */
  moduleEvents(moduleId: string, events: EventReader): void {
    if (events.count === 0) return;
    for (const s of this.#order) {
      if (s.listen !== moduleId || s.faulted || !s.kernel.handleModuleEvent) continue;
      for (let i = 0; i < events.count; i++) {
        const kind = events.kind(i);
        if (s.listenEvent && s.listenEvent !== kind) continue;
        s.kernel.handleModuleEvent(kind, events.value(i));
      }
    }
  }

  /** True if any source listens to this module's events (lets the engine skip the call). */
  hasListeners(moduleId: string): boolean {
    for (const s of this.#order) if (s.listen === moduleId) return true;
    return false;
  }

  /** Each connection's native source value, plan order. */
  connectionRaw(): Float32Array {
    const out = new Float32Array(this.#planConns.length);
    for (let i = 0; i < out.length; i++) out[i] = this.#planConns[i]!.raw;
    return out;
  }

  /** Preview history since the last call, flattened [planIndex, count, values…], and the sources' stats. */
  drainSourceTelemetry(planIndexOf: (id: string) => number | undefined): { hist: Float32Array; stats: Float32Array } {
    let n = 0;
    for (const s of this.#order) n += 2 + s.histCount;
    const hist = new Float32Array(n);
    const stats = new Float32Array(this.#order.length * 5);
    let k = 0;
    this.#order.forEach((s, j) => {
      const idx = planIndexOf(s.id) ?? -1;
      hist[k++] = idx;
      hist[k++] = s.histCount;
      for (let i = 0; i < s.histCount; i++) hist[k++] = s.hist[i]!;
      s.histCount = 0;
      stats[j * 5] = idx;
      if (s.kernel.sourceStats && !s.faulted) {
        try {
          s.kernel.sourceStats(s.stats);
        } catch {
          s.stats.fill(0);
        }
      }
      stats.set(s.stats, j * 5 + 1);
    });
    return { hist, stats };
  }

  /** Current per-connection values in plan order (units of the span; absolute: normalised target). */
  connectionValues(): Float32Array {
    const out = new Float32Array(this.#planConns.length);
    for (let i = 0; i < out.length; i++) out[i] = this.#planConns[i]!.shown;
    return out;
  }

  /** Testing and inspection: a connection's kernel instance state. */
  instanceState(id: string): unknown {
    return this.#conns.find((c) => c.id === id)?.state;
  }

  /** Modules whose parameters are evaluated here (the engine must not update them again). */
  isSource(id: string): boolean {
    return this.#sources.has(id);
  }

  /** Targets with at least one connection: [host, paramIndex] pairs for telemetry. */
  forEachTarget(fn: (h: ModHostModule, param: number) => void): void {
    const seen = new Set<string>();
    for (const c of this.#conns) {
      const key = `${c.target.id}|${c.paramIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fn(c.target, c.paramIndex);
    }
  }

  get currentFrame(): number {
    return this.#currentFrame;
  }
}

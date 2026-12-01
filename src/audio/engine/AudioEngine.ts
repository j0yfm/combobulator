/**
 * AudioEngine: the main-thread facade over the engine worklet (ARCHITECTURE §1, §5, §13).
 *
 * It owns the AudioContext, the engine AudioWorkletNode, a safety GainNode,
 * optional hardware input, and the compiled-plan index used to address
 * parameters by number. It does not own the patch: callers pass PatchGraphs to
 * setGraph() and value changes to setParam(). There is no React dependency;
 * the UI subscribes through subscribe()/getStatus() and onTelemetry().
 *
 * Audio graph:  [input source] → EngineNode → SafetyGain → destination
 * The safety GainNode lets panic() silence the output even if the worklet has
 * stalled. It's scheduled directly on the audio clock, independent of the
 * message port.
 */
import type { ModConnection } from '../../types/modulation.ts';
import type { PatchGraph } from '../../types/graph.ts';
import type { EngineCommand, EngineReport, LimiterConfig } from '../../types/protocol.ts';
import type { ChannelMapSpec } from '../../types/channels.ts';
import { MAX_ENGINE_CHANNELS } from '../../types/channels.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import { compileGraph, GraphCompileError, type PlanIndex } from '../../core/graph/compile.ts';
import { sanitizeValue } from '../../core/parameters/mapping.ts';
import type { AudioContextLike, AudioNodeLike, AudioPlatform, EngineNodeLike, GainNodeLike, MediaStreamLike } from './platform.ts';

export type EngineState =
  | 'uninitialized' // nothing created yet
  | 'initializing' // context and worklet loading
  | 'running' // audio flowing
  | 'stopping' // fading out before suspend
  | 'stopped' // stop(): faded out, kernels reset, context suspended
  | 'suspended' // suspend() (or the browser) froze the context; state preserved
  | 'closed' // shutdown(): everything released; init() may be called again
  | 'error'; // initialisation failed or the processor crashed

export interface OutputSettings {
  gainDb: number;
  mute: boolean;
  limiter: LimiterConfig;
  dcBlock: boolean;
}

export interface EngineStatus {
  state: EngineState;
  sampleRate: number | null;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  /** Engine bus width N. */
  channels: number;
  /** Lanes sent to the hardware (M). */
  hardwareOutputChannels: number;
  maxHardwareChannels: number | null;
  revision: number;
  appliedRevision: number;
  cpuLoad: number;
  cpuPeak: number;
  highResTimer: boolean | null;
  panic: boolean;
  output: OutputSettings;
  input: { enabled: boolean; label: string | null; channels: number; error: string | null };
  outputDeviceId: string | null;
  sinkSelectionSupported: boolean;
  faults: Array<{ moduleId: string; message: string }>;
  lastError: string | null;
  /**
   * Increments every time a new engine instance starts (init after shutdown or error).
   * Decoded assets live inside the engine, so a new generation means they must be loaded again.
   */
  assetGeneration: number;
  /** Asset IDs whose decoded audio is resident in the current engine. */
  loadedAssets: ReadonlySet<string>;
}

/** Decoded audio handed to the engine. The channel buffers are transferred (detached on the main thread). */
export interface DecodedAudio {
  sampleRate: number;
  channels: Float32Array[];
}

export type TelemetryReport = Extract<EngineReport, { type: 'telemetry' }>;

/** Preview values kept per modulator on the main thread (~2.7 s at 48 kHz). */
export const SOURCE_HISTORY = 1024;

export interface AudioEngineOptions {
  /** URL of the bundled engine worklet (see build/vite-plugin-audio-worklet.ts). */
  workletUrl: string;
  platform: AudioPlatform;
  registry: DescriptorRegistry;
  /** Initial engine bus width N (default 2). */
  channels?: number;
  /** Requested hardware output lanes; clamped to the device maximum. */
  hardwareOutputChannels?: number;
  telemetryHz?: number;
  readyTimeoutMs?: number;
}

export type SetGraphResult = { ok: true; revision: number } | { ok: false; error: string; reason: string; path?: string[] };

const DEFAULT_OUTPUT: OutputSettings = {
  gainDb: 0,
  mute: false,
  limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 },
  dcBlock: true,
};

export class AudioEngine {
  #opts: AudioEngineOptions;
  #platform: AudioPlatform;
  #ctx: AudioContextLike | null = null;
  #node: EngineNodeLike | null = null;
  #safety: GainNodeLike | null = null;
  #inputSource: AudioNodeLike | null = null;
  #inputStream: MediaStreamLike | null = null;
  #initPromise: Promise<void> | null = null;
  #readyResolve: (() => void) | null = null;
  #stoppedResolve: (() => void) | null = null;

  #graph: PatchGraph | null = null;
  #index: PlanIndex | null = null;
  #revision = 0;
  #inputMap: ChannelMapSpec | undefined;
  #outputMap: ChannelMapSpec | undefined;

  #status: EngineStatus;
  #listeners = new Set<() => void>();
  #telemetryListeners = new Set<(t: TelemetryReport) => void>();
  #reportListeners = new Set<(r: EngineReport) => void>();
  #lastCpuPublish = 0;
  /** Latest per-module output peaks (per lane), keyed by module ID. Read by card meters. */
  #moduleLevels = new Map<string, Float32Array>();
  /** Latest kernel telemetry values: moduleId → (key → value). */
  #moduleScalars = new Map<string, Map<number, number>>();
  /** assetId → asset-table index (allocated on first reference; stable for the engine's lifetime). */
  #assetIndex = new Map<string, number>();
  #nextAssetIndex = 0;
  #pendingAssets = new Map<string, DecodedAudio>();

  constructor(opts: AudioEngineOptions) {
    this.#opts = opts;
    this.#platform = opts.platform;
    this.#status = {
      state: 'uninitialized',
      sampleRate: null,
      baseLatencyMs: null,
      outputLatencyMs: null,
      channels: clampChannels(opts.channels ?? 2),
      hardwareOutputChannels: 2,
      maxHardwareChannels: null,
      revision: 0,
      appliedRevision: 0,
      cpuLoad: 0,
      cpuPeak: 0,
      highResTimer: null,
      panic: false,
      output: { ...DEFAULT_OUTPUT, limiter: { ...DEFAULT_OUTPUT.limiter } },
      input: { enabled: false, label: null, channels: 0, error: null },
      outputDeviceId: null,
      sinkSelectionSupported: false,
      faults: [],
      lastError: null,
      assetGeneration: 0,
      loadedAssets: new Set(),
    };
  }

  /* ------------------------------ status ------------------------------ */

  getStatus = (): EngineStatus => this.#status;

  /** Subscribe to status changes (compatible with React's useSyncExternalStore). */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** High-rate meter data. Listeners must not trigger React renders per call. */
  onTelemetry(listener: (t: TelemetryReport) => void): () => void {
    this.#telemetryListeners.add(listener);
    return () => this.#telemetryListeners.delete(listener);
  }

  /* ---------------- recording capture (M7) ---------------- */

  /** True while the worklet node exists (capture commands can be delivered). */
  get canCapture(): boolean {
    return !!this.#node;
  }

  /** Start capturing; `buffers` (the chunk pool) is transferred to the audio thread. */
  startCapture(recordingId: string, channels: number, chunkFrames: number, source: { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; moduleId: string }, buffers: ArrayBuffer[]): boolean {
    if (!this.#node) return false;
    let src: { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; module: number };
    if (source.kind === 'module') {
      const m = this.#index?.moduleIndex.get(source.moduleId);
      if (m === undefined) return false;
      src = { kind: 'module', module: m };
    } else src = source;
    this.#send({ type: 'record/start', recordingId, channels, chunkFrames, source: src, buffers }, buffers);
    return true;
  }

  returnCaptureBuffer(recordingId: string, buffer: ArrayBuffer): void {
    this.#send({ type: 'record/buffer', recordingId, buffer }, [buffer]);
  }

  pauseCapture(paused: boolean): void {
    this.#send({ type: 'record/pause', paused });
  }

  stopCapture(): void {
    this.#send({ type: 'record/stop' });
  }

  /** Every raw report from the engine (diagnostics, tests). */
  onReport(listener: (r: EngineReport) => void): () => void {
    this.#reportListeners.add(listener);
    return () => this.#reportListeners.delete(listener);
  }

  #update(patch: Partial<EngineStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const l of this.#listeners) l();
  }

  #fail(message: string): void {
    this.#update({ state: 'error', lastError: message });
  }

  /* ------------------------------ lifecycle ------------------------------ */

  /**
   * Create the AudioContext, load the worklet, build the node graph and wait
   * for the processor's ready message. Must be called from a user gesture the
   * first time (browser autoplay policy). Idempotent while running.
   */
  init(): Promise<void> {
    if (this.#initPromise) return this.#initPromise;
    this.#initPromise = this.#doInit().catch((err) => {
      this.#initPromise = null;
      this.#teardown();
      const message = err instanceof Error ? err.message : String(err);
      this.#fail(message);
      throw err instanceof Error ? err : new Error(message);
    });
    return this.#initPromise;
  }

  async #doInit(): Promise<void> {
    this.#assetIndex.clear();
    this.#nextAssetIndex = 0;
    this.#update({ state: 'initializing', lastError: null, faults: [], loadedAssets: new Set(), assetGeneration: this.#status.assetGeneration + 1 });
    const ctx = this.#platform.createContext({ latencyHint: 'interactive' });
    this.#ctx = ctx;

    try {
      await ctx.audioWorklet.addModule(this.#opts.workletUrl);
    } catch (err) {
      throw new Error(`Could not load the audio engine worklet from "${this.#opts.workletUrl}": ${(err as Error)?.message ?? err}`);
    }

    // The node is created as wide as the device allows (fixed for its lifetime); how many of
    // those outputs are used is a runtime setting (output/channels), so changing it never
    // rebuilds the node or drops loaded audio.
    const maxHw = Math.max(1, Math.min(ctx.destination.maxChannelCount || 2, MAX_ENGINE_CHANNELS));
    this.#maxHw = maxHw;
    const hwOut = this.#resolveOutputs();
    this.#applyDestination(ctx, hwOut);

    const node = this.#platform.createEngineNode(ctx, { hardwareOutputChannels: maxHw, inputChannels: 2 });
    const safety = this.#platform.createGain(ctx);
    safety.gain.value = 1;
    node.connect(safety);
    safety.connect(ctx.destination);
    this.#node = node;
    this.#safety = safety;

    node.onprocessorerror = () => {
      this.#fail('The audio processor crashed. Shut down and start again.');
    };
    node.port.onmessage = (ev) => this.#onReport(ev.data as EngineReport);
    ctx.onstatechange = () => this.#onContextState();

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#readyResolve = null;
        reject(new Error('The audio engine did not respond (worklet ready timeout).'));
      }, this.#opts.readyTimeoutMs ?? 5000);
      this.#readyResolve = () => {
        clearTimeout(timer);
        resolve();
      };
    });

    this.#update({
      sampleRate: ctx.sampleRate,
      baseLatencyMs: ctx.baseLatency !== undefined ? ctx.baseLatency * 1000 : null,
      outputLatencyMs: ctx.outputLatency !== undefined ? ctx.outputLatency * 1000 : null,
      hardwareOutputChannels: hwOut,
      maxHardwareChannels: maxHw,
      sinkSelectionSupported: typeof ctx.setSinkId === 'function',
    });

    this.#send({ type: 'telemetry/subscribe', streams: [{ kind: 'engine', maxHz: this.#opts.telemetryHz ?? 30 }] });
    this.#sendOutputConfig();
    this.#send({ type: 'output/channels', count: hwOut });
    for (const [id, data] of this.#pendingAssets) this.#sendAsset(id, data);
    this.#pendingAssets.clear();
    if (this.#graph) this.#compileAndSend(this.#graph, 1);
    this.#onContextState();
  }

  /** Initialise if needed, resume the context and fade the transport in. */
  async start(): Promise<void> {
    // A context the browser closed cannot be resumed: rebuild it (M8).
    if (this.#ctx?.state === 'closed' || this.#status.state === 'closed') await this.shutdown();
    await this.init();
    const ctx = this.#ctx!;
    this.#send({ type: 'engine/transport', running: true, fadeMs: 30, resetOnStop: false });
    if (ctx.state !== 'running') await ctx.resume();
    this.#update({ state: 'running' });
  }

  /** Fade out, reset every kernel (a fresh start next time), then suspend the context. */
  async stop(): Promise<void> {
    const ctx = this.#ctx;
    if (!ctx || this.#status.state === 'closed') return;
    if (ctx.state === 'running') {
      this.#update({ state: 'stopping' });
      const stopped = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500); // never hang if the worklet is unresponsive
        this.#stoppedResolve = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#send({ type: 'engine/transport', running: false, fadeMs: 40, resetOnStop: true });
      await stopped;
      this.#stoppedResolve = null;
      await ctx.suspend();
    }
    this.#update({ state: 'stopped' });
  }

  /** Freeze audio immediately, preserving all DSP state. */
  async suspend(): Promise<void> {
    if (!this.#ctx) return;
    await this.#ctx.suspend();
    this.#update({ state: 'suspended' });
  }

  async resume(): Promise<void> {
    if (!this.#ctx) return;
    this.#send({ type: 'engine/transport', running: true, fadeMs: 10, resetOnStop: false });
    await this.#ctx.resume();
    this.#update({ state: 'running' });
  }

  /** Release everything. init() or start() may be called again afterwards. */
  async shutdown(): Promise<void> {
    const ctx = this.#ctx;
    this.#teardown();
    this.#initPromise = null;
    if (ctx && ctx.state !== 'closed') {
      try {
        await ctx.close();
      } catch {
        // already closing
      }
    }
    this.#update({
      state: 'closed',
      cpuLoad: 0,
      cpuPeak: 0,
      panic: false,
      appliedRevision: 0,
      input: { enabled: false, label: null, channels: 0, error: null },
    });
  }

  #teardown(): void {
    this.#stopInputStream();
    if (this.#node) {
      this.#node.port.onmessage = null;
      this.#node.onprocessorerror = null;
      try {
        this.#node.disconnect();
      } catch {
        /* ignore */
      }
    }
    try {
      this.#safety?.disconnect();
    } catch {
      /* ignore */
    }
    if (this.#ctx) this.#ctx.onstatechange = null;
    this.#node = null;
    this.#safety = null;
    this.#ctx = null;
    this.#readyResolve = null;
  }

  #onContextState(): void {
    const ctx = this.#ctx;
    if (!ctx) return;
    const s = this.#status.state;
    if (ctx.state === 'running' && s !== 'stopping' && s !== 'error') this.#update({ state: 'running' });
    else if (ctx.state === 'suspended' && (s === 'running' || s === 'initializing')) this.#update({ state: 'suspended' });
    else if (ctx.state === 'closed' && s !== 'closed') this.#update({ state: 'closed' });
  }

  /* ------------------------------ graph & parameters ------------------------------ */

  /**
   * Compile and send a graph. Existing modules (by ID) keep their DSP state;
   * changed connections crossfade. Safe to call before init(): the plan is
   * sent once the engine is ready.
   */
  setGraph(graph: PatchGraph, fadeMs = 15): SetGraphResult {
    try {
      this.#compileAndSend(graph, fadeMs); // throws before anything is sent if the graph is invalid
      this.#graph = graph;
      return { ok: true, revision: this.#revision };
    } catch (err) {
      if (err instanceof GraphCompileError) {
        const r: SetGraphResult = { ok: false, error: err.message, reason: err.reason };
        if (err.path) r.path = err.path.map(String);
        return r;
      }
      return { ok: false, error: (err as Error)?.message ?? String(err), reason: 'internal' };
    }
  }

  /** Change the engine bus width N (1–32). Recompiles the current graph; the engine fades through the change. */
  setChannels(channels: number): SetGraphResult {
    this.#update({ channels: clampChannels(channels) });
    this.#refreshOutputs();
    return this.#graph ? this.setGraph(this.#graph) : { ok: true, revision: this.#revision };
  }

  /**
   * How many hardware outputs to use: a number (clamped to the device), or null for
   * automatic (the bus width, at least 2, at most what the device offers).
   */
  setOutputChannels(count: number | null): void {
    this.#outputRequest = count === null ? null : Math.max(1, Math.min(MAX_ENGINE_CHANNELS, count | 0));
    this.#refreshOutputs();
  }

  #maxHw = 0;
  #outputRequest: number | null = null;

  #resolveOutputs(): number {
    const max = this.#maxHw || 2;
    const want = this.#outputRequest ?? this.#opts.hardwareOutputChannels ?? Math.max(2, this.#status.channels);
    return Math.max(1, Math.min(want, max));
  }

  #applyDestination(ctx: AudioContextLike, count: number): void {
    try {
      ctx.destination.channelCount = count;
      ctx.destination.channelCountMode = 'explicit';
      ctx.destination.channelInterpretation = 'discrete';
    } catch {
      // The device refused this count; the runtime still writes only `count` lanes.
    }
  }

  #refreshOutputs(): void {
    if (!this.#ctx || !this.#maxHw) return;
    const n = this.#resolveOutputs();
    if (n === this.#status.hardwareOutputChannels) return;
    this.#applyDestination(this.#ctx, n);
    this.#send({ type: 'output/channels', count: n });
    this.#update({ hardwareOutputChannels: n });
  }

  setChannelMaps(maps: { input?: ChannelMapSpec; output?: ChannelMapSpec }): SetGraphResult {
    if (maps.input) this.#inputMap = maps.input;
    if (maps.output) this.#outputMap = maps.output;
    return this.#graph ? this.setGraph(this.#graph) : { ok: true, revision: this.#revision };
  }

  #compileAndSend(graph: PatchGraph, fadeMs: number): void {
    const settings: { channels: number; inputMap?: ChannelMapSpec; outputMap?: ChannelMapSpec; assetIndex: (id: string) => number } = {
      channels: this.#status.channels,
      assetIndex: (id) => this.#assetIndexFor(id),
    };
    if (this.#inputMap) settings.inputMap = this.#inputMap;
    if (this.#outputMap) settings.outputMap = this.#outputMap;
    const { plan, index } = compileGraph(graph, this.#opts.registry, settings, this.#revision + 1);
    this.#revision = plan.revision;
    this.#index = index;
    this.#update({ revision: this.#revision });
    this.#send({ type: 'graph/apply', plan, fadeMs });
  }

  /**
   * Set a nominal parameter value (physical units). The value is sanitised
   * against the parameter's spec; the stored value is returned, or null if
   * the module or parameter is unknown in the current plan.
   *
   * The engine doesn't edit the caller's PatchGraph. Callers must keep their
   * own copy in sync, or the next setGraph() will restore old values.
   */
  setParam(moduleId: string, paramId: string, value: number): number | null {
    const idx = this.#index;
    if (!idx) return null;
    const m = idx.moduleIndex.get(moduleId);
    if (m === undefined) return null;
    const layout = idx.layouts[m]!;
    const p = layout.indexOf[paramId];
    if (p === undefined) return null;
    const stored = sanitizeValue(layout.specs[p]!, value);
    this.#send({ type: 'param/set', module: m, param: p, value: stored, revision: idx.revision });
    return stored;
  }

  /** Per-channel offsets for one parameter (normalised, one per channel), or null to clear. */
  setLaneOffsets(moduleId: string, paramId: string, offsets: readonly number[] | null): boolean {
    const idx = this.#index;
    const m = idx?.moduleIndex.get(moduleId);
    if (!idx || m === undefined) return false;
    const p = idx.layouts[m]!.indexOf[paramId];
    if (p === undefined) return false;
    this.#send({ type: 'param/lanes', module: m, param: p, offsets: offsets ? [...offsets] : null, revision: idx.revision });
    return true;
  }

  setBypass(moduleId: string, bypass: boolean): boolean {
    const m = this.#index?.moduleIndex.get(moduleId);
    if (m === undefined || !this.#index) return false;
    this.#send({ type: 'module/bypass', module: m, bypass, revision: this.#index.revision });
    return true;
  }

  sendModuleCommand(moduleId: string, name: string, args: number[] = []): boolean {
    const m = this.#index?.moduleIndex.get(moduleId);
    if (m === undefined || !this.#index) return false;
    this.#send({ type: 'module/command', module: m, name, args, revision: this.#index.revision });
    return true;
  }

  /* ------------------------------ output & safety ------------------------------ */

  setOutput(patch: Partial<OutputSettings>): void {
    const output: OutputSettings = {
      ...this.#status.output,
      ...patch,
      limiter: { ...this.#status.output.limiter, ...(patch.limiter ?? {}) },
    };
    if (!Number.isFinite(output.gainDb)) output.gainDb = 0;
    output.gainDb = Math.max(-96, Math.min(12, output.gainDb));
    output.limiter.ceilingDb = Math.max(-24, Math.min(0, output.limiter.ceilingDb));
    this.#update({ output });
    this.#sendOutputConfig();
  }

  #sendOutputConfig(): void {
    const o = this.#status.output;
    this.#send({ type: 'output/config', gainDb: o.gainDb, mute: o.mute, limiter: o.limiter, dcBlock: o.dcBlock });
  }

  /**
   * Panic: silence immediately and reliably. Two independent paths:
   *  1. the safety GainNode is set to 0 on the audio clock (works even if the worklet hangs)
   *  2. the engine zeroes its output and resets every kernel (clears delay lines and feedback)
   */
  panic(): void {
    const ctx = this.#ctx;
    if (ctx && this.#safety) {
      const t = ctx.currentTime;
      this.#safety.gain.cancelScheduledValues(t);
      this.#safety.gain.setValueAtTime(0, t);
    }
    this.#send({ type: 'output/panic' });
    this.#update({ panic: true });
  }

  /** Leave panic with a short fade-in. Kernels were reset by panic(), so sound restarts from a clean state. */
  releasePanic(fadeMs = 50): void {
    const ctx = this.#ctx;
    this.#send({ type: 'output/panic-release', fadeMs });
    if (ctx && this.#safety) {
      const t = ctx.currentTime;
      this.#safety.gain.cancelScheduledValues(t);
      this.#safety.gain.setValueAtTime(0, t);
      this.#safety.gain.linearRampToValueAtTime(1, t + fadeMs / 1000);
    }
    this.#update({ panic: false });
  }

  /* ------------------------------ I/O ------------------------------ */

  async listDevices(): Promise<{ inputs: Array<{ id: string; label: string }>; outputs: Array<{ id: string; label: string }> }> {
    const all = (await this.#platform.enumerateDevices?.()) ?? [];
    const map = (kind: string) => all.filter((d) => d.kind === kind).map((d) => ({ id: d.deviceId, label: d.label || d.deviceId || 'default' }));
    return { inputs: map('audioinput'), outputs: map('audiooutput') };
  }

  /** Route a hardware input into the engine. Browser processing (echo cancellation, AGC, noise suppression) is disabled. */
  async enableInput(deviceId?: string): Promise<void> {
    if (!this.#ctx || !this.#node) throw new Error('Start the engine before enabling input.');
    if (!this.#platform.getUserMedia || !this.#platform.createMediaStreamSource) throw new Error('Audio input is not available in this browser.');
    this.#stopInputStream();
    try {
      const audio: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      };
      if (deviceId) audio.deviceId = { exact: deviceId };
      const stream = await this.#platform.getUserMedia({ audio });
      const source = this.#platform.createMediaStreamSource(this.#ctx, stream);
      source.connect(this.#node);
      this.#inputStream = stream;
      this.#inputSource = source;
      const track = stream.getTracks()[0];
      this.#update({
        input: { enabled: true, label: track?.label ?? null, channels: track?.getSettings?.().channelCount ?? 2, error: null },
      });
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      this.#update({ input: { enabled: false, label: null, channels: 0, error: message } });
      throw err;
    }
  }

  disableInput(): void {
    this.#stopInputStream();
    this.#update({ input: { enabled: false, label: null, channels: 0, error: null } });
  }

  #stopInputStream(): void {
    try {
      this.#inputSource?.disconnect();
    } catch {
      /* ignore */
    }
    this.#inputStream?.getTracks().forEach((t) => t.stop());
    this.#inputSource = null;
    this.#inputStream = null;
  }

  /** Choose the output device (Chromium's AudioContext.setSinkId). */
  async setOutputDevice(deviceId: string): Promise<void> {
    if (!this.#ctx?.setSinkId) throw new Error('Choosing an output device is not supported in this browser.');
    await this.#ctx.setSinkId(deviceId);
    this.#update({ outputDeviceId: deviceId });
  }

  /* ------------------------------ assets ------------------------------ */

  #assetIndexFor(assetId: string): number {
    let i = this.#assetIndex.get(assetId);
    if (i === undefined) {
      i = this.#nextAssetIndex++;
      this.#assetIndex.set(assetId, i);
    }
    return i;
  }

  /**
   * Hand decoded audio to the engine. The channel buffers are transferred, so
   * the caller's arrays become detached: the main thread keeps no second copy.
   * Before the engine is running, the data is queued and sent on init.
   */
  loadAsset(assetId: string, data: DecodedAudio): void {
    if (!this.#node || this.#status.state === 'initializing') {
      this.#pendingAssets.set(assetId, data);
      return;
    }
    this.#sendAsset(assetId, data);
  }

  #sendAsset(assetId: string, data: DecodedAudio): void {
    const index = this.#assetIndexFor(assetId);
    const frames = data.channels[0]?.length ?? 0;
    const buffers = data.channels.map((c) => c.buffer as ArrayBuffer);
    this.#send({ type: 'asset/load', assetIndex: index, sampleRate: data.sampleRate, channels: buffers, frames }, buffers);
    this.#update({ loadedAssets: new Set([...this.#status.loadedAssets, assetId]) });
  }

  /** Free an asset's decoded audio in the engine (modules referencing it go silent). */
  releaseAsset(assetId: string): void {
    const index = this.#assetIndex.get(assetId);
    this.#pendingAssets.delete(assetId);
    if (index === undefined) return;
    this.#send({ type: 'asset/release', assetIndex: index });
    const next = new Set(this.#status.loadedAssets);
    next.delete(assetId);
    this.#update({ loadedAssets: next });
  }

  isAssetLoaded(assetId: string): boolean {
    return this.#status.loadedAssets.has(assetId) || this.#pendingAssets.has(assetId);
  }

  /** Latest kernel telemetry value for a module (for example Play's position), or undefined. */
  getModuleScalar(moduleId: string, key: number): number | undefined {
    return this.#moduleScalars.get(moduleId)?.get(key);
  }

  /** Latest output peak per lane of a module (0..1+), or undefined if not playing. */
  getModuleLevels(moduleId: string): Float32Array | undefined {
    return this.#moduleLevels.get(moduleId);
  }

  /**
   * Live edit of one modulation connection's settings (amount, polarity,
   * mapping, range, smoothing, enabled, phase, rate scale). No recompilation;
   * the connection's instance state is kept. The stored graph is updated too.
   */
  updateModulation(conn: ModConnection): void {
    if (this.#graph) this.#graph = { ...this.#graph, modulation: this.#graph.modulation.map((c) => (c.id === conn.id ? conn : c)) };
    this.#send({ type: 'mod/update', id: conn.id, connection: conn, revision: this.#index?.revision ?? 0 });
  }

  /** Latest effective (modulated, smoothed) value of a modulated parameter, or undefined if it isn't modulated. */
  getModulatedValue(moduleId: string, paramId: string): number | undefined {
    return this.#modValues.get(`${moduleId}|${paramId}`);
  }

  /** Latest output of a modulation connection, in units of its span (−1..1 typical); undefined if inactive. */
  getModConnValue(connId: string): number | undefined {
    return this.#modConnValues.get(connId);
  }

  /** Latest native value of a connection's own trajectory (what the source does for that destination). */
  getModConnRaw(connId: string): number | undefined {
    return this.#modConnRaw.get(connId);
  }

  /**
   * A modulator's preview trajectory: the most recent values, one per render
   * quantum (about 2.7 ms), oldest first, in a ring of SOURCE_HISTORY values.
   * `write` counts every value ever appended, so callers can tell what's new.
   */
  getModSourceHistory(moduleId: string): { data: Float32Array; write: number } | undefined {
    return this.#sourceHist.get(moduleId);
  }

  /** Source-level stats (Peak: input level, threshold, trigger count, audio on). */
  getModSourceStats(moduleId: string): Float32Array | undefined {
    return this.#sourceStats.get(moduleId);
  }

  /**
   * Show a module's analysis frames (Viz, Band spectrum). Reference-counted;
   * returns the unsubscribe function. Survives engine restarts.
   */
  subscribeAnalysis(moduleId: string): () => void {
    const n = (this.#analysisRefs.get(moduleId) ?? 0) + 1;
    this.#analysisRefs.set(moduleId, n);
    if (n === 1) this.#send({ type: 'analysis/subscribe', moduleId, on: true });
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (this.#analysisRefs.get(moduleId) ?? 1) - 1;
      if (left <= 0) {
        this.#analysisRefs.delete(moduleId);
        this.#analysis.delete(moduleId);
        this.#send({ type: 'analysis/subscribe', moduleId, on: false });
      } else this.#analysisRefs.set(moduleId, left);
    };
  }

  /** Latest analysis frame of a module (seq increments with every new frame). */
  getAnalysis(moduleId: string, key: number): { data: Float32Array; seq: number } | undefined {
    return this.#analysis.get(moduleId)?.get(key);
  }

  #analysisRefs = new Map<string, number>();
  #analysis = new Map<string, Map<number, { data: Float32Array; seq: number }>>();

  #modValues = new Map<string, number>();
  #modConnValues = new Map<string, number>();
  #modConnRaw = new Map<string, number>();
  #sourceHist = new Map<string, { data: Float32Array; write: number }>();
  #sourceStats = new Map<string, Float32Array>();

  #storeModuleLevels(r: TelemetryReport): void {
    const idx = this.#index;
    if (!idx || r.revision !== idx.revision || !r.moduleLevels) return; // indices from another revision: skip
    const lanes = r.moduleLevelLanes;
    const byIndex: string[] = [];
    for (const [id, i] of idx.moduleIndex) {
      byIndex[i] = id;
      this.#moduleLevels.set(id, r.moduleLevels.subarray(i * lanes, (i + 1) * lanes));
    }
    const sc = r.moduleScalars;
    if (sc) {
      for (let k = 0; k + 2 < sc.length; k += 3) {
        const id = byIndex[sc[k]!];
        if (!id) continue;
        let m = this.#moduleScalars.get(id);
        if (!m) this.#moduleScalars.set(id, (m = new Map()));
        m.set(sc[k + 1]!, sc[k + 2]!);
      }
    }
    this.#modValues.clear();
    const act = r.modActivity;
    if (act) {
      for (let k = 0; k + 2 < act.length; k += 3) {
        const id = byIndex[act[k]!];
        const spec = id !== undefined ? idx.layouts[act[k]!]?.specs[act[k + 1]!] : undefined;
        if (id && spec) this.#modValues.set(`${id}|${spec.id}`, act[k + 2]!);
      }
    }
    this.#modConnValues.clear();
    const cv = r.modConnValues;
    if (cv && idx.modIndex) for (const [cid, i] of idx.modIndex) if (i < cv.length) this.#modConnValues.set(cid, cv[i]!);
    this.#modConnRaw.clear();
    const cr = r.modConnRaw;
    if (cr && idx.modIndex) for (const [cid, i] of idx.modIndex) if (i < cr.length) this.#modConnRaw.set(cid, cr[i]!);
    const sh = r.modSourceHist;
    if (sh) {
      for (let k = 0; k + 1 < sh.length; ) {
        const id = byIndex[sh[k]!];
        const n = sh[k + 1]!;
        if (id) {
          let h = this.#sourceHist.get(id);
          if (!h) this.#sourceHist.set(id, (h = { data: new Float32Array(SOURCE_HISTORY), write: 0 }));
          for (let i = 0; i < n; i++) h.data[h.write++ % SOURCE_HISTORY] = sh[k + 2 + i]!;
        }
        k += 2 + n;
      }
    }
    const st = r.modSourceStats;
    if (st) {
      for (let k = 0; k + 4 < st.length; k += 5) {
        const id = byIndex[st[k]!];
        if (id) this.#sourceStats.set(id, st.slice(k + 1, k + 5));
      }
    }
  }

  /* ------------------------------ messaging ------------------------------ */

  #send(cmd: EngineCommand, transfer?: Transferable[]): void {
    this.#node?.port.postMessage(cmd, transfer ?? []);
  }

  #onReport(r: EngineReport): void {
    for (const l of this.#reportListeners) l(r);
    switch (r.type) {
      case 'ready':
        this.#update({ highResTimer: r.highResTimer });
        // A new engine instance: renew analysis subscriptions.
        for (const id of this.#analysisRefs.keys()) this.#send({ type: 'analysis/subscribe', moduleId: id, on: true });
        this.#readyResolve?.();
        this.#readyResolve = null;
        return;
      case 'graph/applied':
        this.#update({ appliedRevision: r.revision });
        return;
      case 'transport/stopped':
        this.#stoppedResolve?.();
        return;
      case 'analysis': {
        if (!this.#analysisRefs.has(r.moduleId)) return;
        let m = this.#analysis.get(r.moduleId);
        if (!m) this.#analysis.set(r.moduleId, (m = new Map()));
        const prev = m.get(r.key);
        m.set(r.key, { data: r.data, seq: (prev?.seq ?? 0) + 1 });
        return;
      }
      case 'telemetry': {
        this.#storeModuleLevels(r);
        for (const l of this.#telemetryListeners) l(r);
        const now = Date.now();
        if (now - this.#lastCpuPublish > 250) {
          this.#lastCpuPublish = now;
          this.#update({ cpuLoad: r.cpuLoad, cpuPeak: r.cpuPeak });
        }
        return;
      }
      case 'module/fault':
        this.#update({ faults: [...this.#status.faults, { moduleId: String(r.moduleId), message: r.message }].slice(-20) });
        return;
      case 'error':
        this.#update({ lastError: r.message });
        return;
      default:
        return;
    }
  }
}

function clampChannels(n: number): number {
  return Math.max(1, Math.min(MAX_ENGINE_CHANNELS, Math.round(Number.isFinite(n) ? n : 2)));
}

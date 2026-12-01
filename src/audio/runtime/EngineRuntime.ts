/**
 * EngineRuntime: the whole audio graph executor, running inside one
 * AudioWorkletProcessor (ARCHITECTURE §0 D1, §6).
 *
 * Pure TypeScript with no worklet globals, so tests drive it directly under
 * Node. The worklet entry (src/audio/worklets/engine.worklet.ts) is a thin
 * wrapper that forwards port messages to handle() and calls process().
 *
 * Real-time rules: process() never allocates on its steady-state path.
 * Allocation happens only while handling messages (between quanta) and in
 * rare structural clean-ups (an edge finished fading out; see #rebuildOrder).
 */
import { CaptureTap } from '../recording/capture.ts';
import type { JsonObject } from '../../types/common.ts';
import type { ModulatorKernel } from '../../types/modulation.ts';
import { ModulationRuntime, type ModHostModule } from '../modulation/ModulationRuntime.ts';
import type { CompiledGraph, CompiledModule } from '../../types/graph.ts';
import type { EngineCommand, EngineReport, LimiterConfig } from '../../types/protocol.ts';
import type { AudioAssetView, Bus, DspKernel, KernelInitContext, ProcessBlock, TelemetrySink } from '../../types/dsp.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ChannelMapSpec } from '../../types/channels.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import { layoutFor } from '../../core/graph/registry.ts';
import { DEFAULT_MAP, mixThroughMatrix, mixThroughMatrixRamped, resolveChannelMatrix, type ResolvedChannelMatrix } from '../../core/channels/map.ts';
import { ModuleParams } from './ModuleParams.ts';
import { EventQueue } from './events.ts';
import { DcBlocker, GainRamp, LaneMeters, PeakLimiter } from '../dsp/protection.ts';

export interface RuntimeModuleRegistry {
  descriptors: DescriptorRegistry;
  createKernel(type: string): DspKernel | null;
  /** Modulator kernels (category 'modulator'), evaluated by the ModulationRuntime. */
  createModulator?(type: string): ModulatorKernel<unknown> | null;
}

export interface RuntimeOptions {
  sampleRate: number;
  maxFrames: number;
  /** Lanes the node outputs (M). */
  hardwareOutputChannels: number;
  registry: RuntimeModuleRegistry;
  post: (msg: EngineReport, transfer?: Transferable[]) => void;
  /** High-resolution clock in ms; omitted means CPU load is not measured. */
  now?: () => number;
}

const DEFAULT_FADE_MS = 15;
const STRUCTURAL_FADE_MS = 8;
const BYPASS_FADE_MS = 10;

function makeBus(channels: number, frames: number): Bus {
  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c++) data.push(new Float32Array(frames));
  return { channels, data };
}

function zeroBus(b: Bus): void {
  for (let c = 0; c < b.channels; c++) b.data[c]!.fill(0);
}

/** Reports a kernel that wrote NaN or Infinity. */
function busIsFinite(b: Bus, frames: number): boolean {
  for (let c = 0; c < b.channels; c++) {
    const d = b.data[c]!;
    let acc = 0;
    for (let i = 0; i < frames; i++) acc += d[i]!;
    if (acc - acc !== 0) return false; // NaN or ±Infinity
  }
  return true;
}

class RtModule implements ModHostModule {
  id: string;
  type: string;
  desc: ModuleDescriptor;
  kernel: DspKernel;
  params: ModuleParams;
  configKey: string;
  seed: number;
  inputs: Bus[] = [];
  outputs: Bus[] = [];
  block: ProcessBlock;
  events = new EventQueue(32);
  emitted = new EventQueue(32);
  /** 0 = active, 1 = bypassed. */
  bypass = new GainRamp(0);
  faulted = false;
  dying = false;
  /** Sort priority: the plan index for live modules; the old position for dying ones. */
  rank = 0;
  /** Edges feeding each input port (rebuilt with the processing order). */
  incoming: RtEdge[][] = [];
  /** Main-output peak per lane since the last telemetry report (card meters). */
  peak: Float32Array = new Float32Array(2);
  /** Asset-table index currently attached per asset slot. */
  assetIdx: Record<string, number> = {};
  config: Readonly<JsonObject>;

  constructor(cm: CompiledModule, desc: ModuleDescriptor, kernel: DspKernel, params: ModuleParams) {
    this.id = cm.id;
    this.type = cm.type;
    this.desc = desc;
    this.kernel = kernel;
    this.params = params;
    this.configKey = JSON.stringify(cm.config);
    this.config = cm.config;
    this.seed = cm.seed;
    this.block = {
      frames: 0,
      currentFrame: 0,
      inputs: this.inputs,
      outputs: this.outputs,
      params,
      events: this.events,
      emit: this.emitted,
    };
  }

  get bypassAmount(): number {
    return this.bypass.value;
  }

  allocateBuses(channels: number, frames: number): void {
    this.peak = new Float32Array(channels);
    this.inputs = this.desc.inputs.map((p) => makeBus(p.channels ?? channels, frames));
    this.outputs = this.desc.outputs.map((p) => makeBus(p.channels ?? channels, frames));
    this.block.inputs = this.inputs;
    this.block.outputs = this.outputs;
  }
}

class RtEdge {
  id: string;
  signature: string;
  from: RtModule | null; // null = engine input
  fromPort: number;
  to: RtModule | null; // null = engine output
  toPort: number;
  feedback: boolean;
  mapSpec: ChannelMapSpec | null;
  ramp: GainRamp;
  removing = false;
  matrix: ResolvedChannelMatrix;

  constructor(
    id: string,
    signature: string,
    from: RtModule | null,
    fromPort: number,
    to: RtModule | null,
    toPort: number,
    feedback: boolean,
    mapSpec: ChannelMapSpec | null,
  ) {
    this.id = id;
    this.signature = signature;
    this.from = from;
    this.fromPort = fromPort;
    this.to = to;
    this.toPort = toPort;
    this.feedback = feedback;
    this.mapSpec = mapSpec;
    this.ramp = new GainRamp(0);
    this.matrix = resolveChannelMatrix(DEFAULT_MAP, 1, 1);
  }
}

export class EngineRuntime {
  readonly sampleRate: number;
  readonly maxFrames: number;
  #registry: RuntimeModuleRegistry;
  #post: RuntimeOptions['post'];
  #now: (() => number) | undefined;

  #channels = 2; // engine bus width N
  #hwOut: number; // M: lanes in use
  #hwUse = 32; // requested number of output lanes (clamped to the node's width)
  #revision = 0;
  #currentFrame = 0;

  #modules = new Map<string, RtModule>();
  /** Decoded audio shared by every module that references it (no per-instance copies). */
  #assets = new Map<number, AudioAssetView>();
  /** Plan-index addressing for fast-path commands (parallel to CompiledGraph.modules). */
  #planModules: RtModule[] = [];
  #edges: RtEdge[] = [];
  #order: RtModule[] = [];
  #outputEdges: RtEdge[] = [];
  #structureDirty = false;
  #pendingDisposal = false;

  #inputBus: Bus;
  #outputBus: Bus;
  #inputMapSpec: ChannelMapSpec = DEFAULT_MAP;
  #outputMapSpec: ChannelMapSpec = DEFAULT_MAP;
  #inputMatrix: ResolvedChannelMatrix;
  #inputMatrixLanes = -1;
  #outputMatrix: ResolvedChannelMatrix;
  #hwBuffers: Float32Array[]; // scratch for the hardware lanes before copying to the node output

  // Output stage
  #dc: DcBlocker;
  #dcEnabled = true;
  #limiter = new PeakLimiter();
  #limiterEnabled = true;
  #masterGain = new GainRamp(1);
  #mute = new GainRamp(1);
  #transport = new GainRamp(1);
  #transportStopping = false;
  #resetOnStop = false;
  #structGate = new GainRamp(1);
  #pendingPlan: CompiledGraph | null = null;
  #panic = false;
  #panicGate = new GainRamp(1);

  // Telemetry
  #outMeters: LaneMeters;
  #inMeters: LaneMeters;
  #telemetryInterval = 0; // frames; 0 = off
  #telemetryCounter = 0;
  #clipMask = 0;
  #cpuAvg = 0;
  #cpuPeak = 0;
  #faultCount = 0;

  /** The modulation subsystem (ARCHITECTURE §7). */
  #mod: ModulationRuntime;
  /** Modules whose analysis frames the UI is showing. */
  #analysisSubs = new Set<string>();

  constructor(opts: RuntimeOptions) {
    this.sampleRate = opts.sampleRate;
    this.maxFrames = opts.maxFrames;
    this.#registry = opts.registry;
    this.#post = opts.post;
    this.#now = opts.now;
    this.#hwOut = Math.max(1, opts.hardwareOutputChannels);
    this.#inputBus = makeBus(this.#channels, this.maxFrames);
    this.#outputBus = makeBus(this.#channels, this.maxFrames);
    this.#inputMatrix = resolveChannelMatrix(DEFAULT_MAP, 0, this.#channels);
    this.#outputMatrix = resolveChannelMatrix(this.#outputMapSpec, this.#channels, this.#hwOut);
    this.#hwBuffers = makeBus(this.#hwOut, this.maxFrames).data;
    this.#dc = new DcBlocker(this.#hwOut, this.sampleRate);
    this.#limiter.configure(this.sampleRate, -1, 150);
    this.#outMeters = new LaneMeters(this.#hwOut);
    this.#inMeters = new LaneMeters(2);
    this.#mod = new ModulationRuntime({
      sampleRate: this.sampleRate,
      createModulator: (type) => this.#registry.createModulator?.(type) ?? null,
      onFault: (moduleId, message) => this.#post({ type: 'module/fault', moduleId: moduleId as never, message, revision: this.#revision }),
    });
  }

  /** The modulation runtime (tests and diagnostics). */
  get modulation(): ModulationRuntime {
    return this.#mod;
  }

  /* ======================= read-only state (tests, diagnostics) ======================= */

  get revision(): number {
    return this.#revision;
  }
  get channels(): number {
    return this.#channels;
  }
  get panicActive(): boolean {
    return this.#panic;
  }
  get processingOrder(): string[] {
    return this.#order.map((m) => m.id);
  }
  get liveEdgeIds(): string[] {
    return this.#edges.filter((e) => !e.removing).map((e) => e.id);
  }
  get assetCount(): number {
    return this.#assets.size;
  }
  get moduleCount(): number {
    return this.#modules.size;
  }
  isFaulted(moduleId: string): boolean {
    return this.#modules.get(moduleId)?.faulted ?? false;
  }
  effectiveValue(moduleId: string, paramIndex: number): number {
    return this.#modules.get(moduleId)?.params.effective[paramIndex] ?? Number.NaN;
  }
  /** Testing hook: set a modulation contribution directly (the modulation runtime arrives in M3). */
  setContribution(moduleId: string, paramIndex: number, value: number): void {
    const m = this.#modules.get(moduleId);
    if (m) m.params.contrib[paramIndex] = value;
  }

  /** Announce readiness (called by the worklet wrapper once constructed). */
  announceReady(highResTimer: boolean): void {
    this.#post({
      type: 'ready',
      sampleRate: this.sampleRate,
      maxFrames: this.maxFrames,
      hardwareOutputChannels: this.#hwOut,
      highResTimer,
    });
  }

  /* ======================= messages ======================= */

  handle(msg: EngineCommand): void {
    try {
      this.#handle(msg);
    } catch (err) {
      this.#post({ type: 'error', message: `Engine command "${msg.type}" failed: ${String((err as Error)?.message ?? err)}` });
    }
  }

  #handle(msg: EngineCommand): void {
    switch (msg.type) {
      case 'graph/apply':
        if (msg.plan.channels !== this.#channels) {
          // Bus width change: fade the output, reallocate, fade back in.
          this.#pendingPlan = msg.plan;
          this.#structGate.set(0, this.#ms(STRUCTURAL_FADE_MS));
        } else {
          this.#applyPlan(msg.plan, msg.fadeMs);
        }
        return;
      case 'param/set': {
        if (msg.revision !== this.#revision) return; // stale indices
        this.#planModules[msg.module]?.params.setNominal(msg.param, msg.value);
        return;
      }
      case 'param/lanes': {
        if (msg.revision !== this.#revision) return;
        const m = this.#planModules[msg.module];
        if (m && m.params.laneCapable[msg.param] === 1) m.params.setLaneOffsets(msg.param, msg.offsets);
        return;
      }
      case 'param/set-many': {
        if (msg.revision !== this.#revision) return;
        const m = this.#planModules[msg.module];
        if (!m) return;
        for (let i = 0; i < msg.params.length; i++) m.params.setNominal(msg.params[i]!, msg.values[i]!);
        return;
      }
      case 'module/bypass': {
        if (msg.revision !== this.#revision) return;
        const m = this.#planModules[msg.module];
        if (m) m.bypass.set(msg.bypass ? 1 : 0, this.#ms(BYPASS_FADE_MS));
        return;
      }
      case 'module/command': {
        if (msg.revision !== this.#revision) return;
        const target = this.#planModules[msg.module];
        if (target && !this.#mod.command(target.id, msg.name, msg.args)) target.kernel.handleCommand?.({ name: msg.name, args: msg.args });
        return;
      }
      case 'module/trigger': {
        this.#planModules[msg.module]?.events.push('trigger', -1, 0, msg.value);
        return;
      }
      case 'output/channels':
        this.#hwUse = Math.max(1, Math.min(32, msg.count | 0));
        return;
      case 'output/config':
        this.#masterGain.set(Math.pow(10, msg.gainDb / 20), this.#ms(20));
        this.#mute.set(msg.mute ? 0 : 1, this.#ms(10));
        this.#configureLimiter(msg.limiter);
        if (msg.dcBlock && !this.#dcEnabled) this.#dc.reset();
        this.#dcEnabled = msg.dcBlock;
        return;
      case 'output/panic':
        this.panic();
        return;
      case 'output/panic-release':
        this.#panic = false;
        this.#panicGate.value = 0;
        this.#panicGate.set(1, this.#ms(Math.max(1, msg.fadeMs)));
        return;
      case 'engine/transport':
        if (msg.running) {
          this.#transportStopping = false;
          this.#transport.set(1, this.#ms(msg.fadeMs));
        } else {
          this.#transportStopping = true;
          this.#resetOnStop = msg.resetOnStop;
          this.#transport.set(0, this.#ms(msg.fadeMs));
        }
        return;
      case 'telemetry/subscribe': {
        const eng = msg.streams.find((s) => s.kind === 'engine');
        this.#telemetryInterval = eng && eng.maxHz > 0 ? Math.max(this.maxFrames, Math.round(this.sampleRate / eng.maxHz)) : 0;
        this.#telemetryCounter = 0;
        return;
      }
      case 'state/request': {
        const states = msg.modules
          .map((i) => this.#planModules[i])
          .filter((m): m is RtModule => !!m)
          .map((m) => ({ moduleId: m.id as never, state: m.kernel.serializeState?.() ?? null }));
        this.#post({ type: 'state/response', requestId: msg.requestId, states });
        return;
      }
      case 'asset/load': {
        const data = msg.channels.map((b) => new Float32Array(b));
        const view: AudioAssetView = { assetIndex: msg.assetIndex, sampleRate: msg.sampleRate, channels: data.length, frames: msg.frames, data };
        this.#assets.set(msg.assetIndex, view);
        for (const m of this.#modules.values()) {
          for (const slot of m.desc.assetSlots) {
            if (m.assetIdx[slot.id] === msg.assetIndex) this.#guard(m, () => m.kernel.attachAsset?.(slot.id, view));
          }
        }
        this.#post({ type: 'asset/loaded', assetIndex: msg.assetIndex, frames: msg.frames, channels: data.length });
        return;
      }
      case 'asset/release': {
        this.#assets.delete(msg.assetIndex);
        for (const m of this.#modules.values()) {
          for (const slot of m.desc.assetSlots) {
            if (m.assetIdx[slot.id] === msg.assetIndex) this.#guard(m, () => m.kernel.attachAsset?.(slot.id, null));
          }
        }
        return;
      }
      case 'mod/update':
        this.#mod.update(msg.connection);
        return;
      case 'analysis/subscribe':
        if (msg.on) this.#analysisSubs.add(msg.moduleId);
        else this.#analysisSubs.delete(msg.moduleId);
        return;
      case 'morph/start':
      case 'morph/position':
      case 'morph/cancel':
        // Morphing runs on the main thread (ARCHITECTURE §26.6); these audio-thread commands stay unused.
        this.#post({ type: 'error', message: `"${msg.type}" is not implemented in the audio thread.` });
        return;
      case 'record/start': {
        if (this.#capture) this.#stopCapture();
        this.#capture = new CaptureTap(msg.recordingId, msg.channels, msg.chunkFrames, msg.source.kind === 'module' ? { kind: 'module', module: msg.source.module } : msg.source, msg.buffers, (m, t) =>
          this.#post({ type: 'record/chunk', recordingId: m.id, index: m.seq, frames: m.frames, buffer: m.buffer }, t),
        );
        return;
      }
      case 'record/buffer':
        if (this.#capture && this.#capture.id === msg.recordingId) this.#capture.giveBack(msg.buffer);
        return;
      case 'record/pause':
        if (this.#capture) this.#capture.paused = msg.paused;
        return;
      case 'record/stop':
        this.#stopCapture();
        return;
    }
  }

  #capture: CaptureTap | null = null;

  #stopCapture(): void {
    const c = this.#capture;
    if (!c) return;
    c.flush();
    this.#capture = null;
    this.#post({ type: 'record/stopped', recordingId: c.id, totalFrames: c.frames, dropped: c.dropped });
  }

  /** Recording tap: reads (never writes) the selected source after this quantum's output is final. */
  #captureQuantum(hwOut: Float32Array[], frames: number): void {
    const c = this.#capture;
    if (!c) return;
    const s = c.source;
    if (s.kind === 'output') c.capture(hwOut, Math.min(hwOut.length, this.#hwOut), frames);
    else if (s.kind === 'bus') c.capture(this.#outputBus.data, this.#channels, frames);
    else {
      const m = this.#planModules[s.module];
      const out = m?.outputs[0];
      if (out) c.capture(out.data, out.channels, frames);
      else c.capture(this.#outputBus.data, 0, frames); // module gone: silence, keeps time
    }
  }

  /** Immediate silence: the output is zeroed from this quantum onward and every kernel is reset. */
  panic(): void {
    this.#panic = true;
    this.#panicGate.set(0, 0);
    for (const m of this.#modules.values()) {
      try {
        m.kernel.reset();
      } catch {
        m.faulted = true;
      }
      m.params.snap();
    }
    this.#mod.reset();
    this.#dc.reset();
    this.#limiter.reset();
  }

  #ms(ms: number): number {
    return Math.round((ms / 1000) * this.sampleRate);
  }

  #configureLimiter(cfg: LimiterConfig): void {
    this.#limiterEnabled = cfg.enabled;
    this.#limiter.configure(this.sampleRate, cfg.ceilingDb, cfg.releaseMs);
  }

  /* ======================= graph application ======================= */

  #kernelContext(cm: CompiledModule, desc: ModuleDescriptor, params: ModuleParams): KernelInitContext {
    return {
      sampleRate: this.sampleRate,
      maxFrames: this.maxFrames,
      channels: this.#channels,
      seed: cm.seed,
      layout: params.layout,
      config: cm.config,
    };
  }

  #applyPlan(plan: CompiledGraph, fadeMs: number): void {
    const fade = this.#ms(fadeMs > 0 ? fadeMs : DEFAULT_FADE_MS);
    const widthChanged = plan.channels !== this.#channels;
    if (widthChanged) {
      this.#channels = plan.channels;
      this.#inputBus = makeBus(this.#channels, this.maxFrames);
      this.#outputBus = makeBus(this.#channels, this.maxFrames);
    }
    this.#inputMapSpec = plan.inputMap;
    this.#inputMatrixLanes = -1; // re-resolve on the next quantum
    this.#outputMapSpec = plan.outputMap;
    this.#outputMatrix = resolveChannelMatrix(this.#outputMapSpec, this.#channels, this.#hwOut);

    // ---- modules ----
    const planIds = new Set<string>(plan.modules.map((m) => m.id));
    const planModules: RtModule[] = [];
    plan.modules.forEach((cm, rank) => {
      const desc = this.#registry.descriptors.get(cm.type);
      let m = this.#modules.get(cm.id);
      if (m && m.type !== cm.type) {
        this.#retire(m);
        m = undefined;
      }
      if (!desc) {
        this.#post({ type: 'error', message: `Unknown module type "${cm.type}"` });
        return;
      }
      if (m) {
        m.dying = false;
        const key = JSON.stringify(cm.config);
        if (key !== m.configKey || widthChanged) {
          const layout = layoutFor(desc, cm.config);
          const params = new ModuleParams(layout, cm.nominal, this.sampleRate, this.maxFrames);
          params.inheritFrom(m.params);
          m.params = params;
          m.block.params = params;
          m.configKey = key;
          m.config = cm.config;
          m.allocateBuses(this.#channels, this.maxFrames);
          this.#guard(m, () => m!.kernel.configure(this.#kernelContext(cm, desc, params)));
        }
        for (let i = 0; i < cm.nominal.length; i++) m.params.setNominal(i, cm.nominal[i]!);
      } else {
        m = this.#createModule(cm, desc);
      }
      this.#applyLanes(m.params, cm, desc);
      m.rank = rank;
      m.bypass.set(cm.bypass ? 1 : 0, m.bypass.value === (cm.bypass ? 1 : 0) ? 0 : this.#ms(BYPASS_FADE_MS));
      m.events.stampIndex = rank;
      m.emitted.stampIndex = rank;
      this.#syncAssets(m, cm.assetIndices);
      planModules[rank] = m;
    });
    for (const m of this.#modules.values()) if (!planIds.has(m.id) && !m.dying) this.#retire(m);
    this.#planModules = planModules;
    this.#mod.apply(plan, planModules);

    // ---- edges ----
    const existing = new Map<string, RtEdge>();
    for (const e of this.#edges) if (!e.removing) existing.set(e.id, e);
    const next: RtEdge[] = this.#edges.filter((e) => e.removing);
    const seen = new Set<string>();
    for (const pe of plan.edges) {
      const from = pe.fromModule >= 0 ? planModules[pe.fromModule] ?? null : null;
      const to = pe.toModule >= 0 ? planModules[pe.toModule] ?? null : null;
      if ((pe.fromModule >= 0 && !from) || (pe.toModule >= 0 && !to)) continue;
      const sig = `${from?.id ?? 'in'}:${pe.fromPort}>${to?.id ?? 'out'}:${pe.toPort}:${pe.feedback ? 'fb' : ''}`;
      seen.add(pe.id);
      const old = existing.get(pe.id);
      if (old && old.signature === sig) {
        old.ramp.set(pe.gain, fade);
        if (JSON.stringify(old.mapSpec) !== JSON.stringify(pe.channelMap) || widthChanged) {
          old.mapSpec = pe.channelMap;
          this.#resolveEdgeMatrix(old);
        }
        next.push(old);
        continue;
      }
      if (old) {
        old.removing = true;
        old.ramp.set(0, fade);
        next.push(old);
      }
      const e = new RtEdge(pe.id, sig, from, pe.fromPort, to, pe.toPort, pe.feedback, pe.channelMap);
      this.#resolveEdgeMatrix(e);
      e.ramp.set(pe.gain, fade);
      next.push(e);
    }
    for (const e of existing.values()) {
      if (!seen.has(e.id)) {
        e.removing = true;
        e.ramp.set(0, fade);
        next.push(e); // keep it until its fade-out completes
      }
    }
    // Edges touching retired modules fade out as well.
    for (const e of next) {
      if ((e.from?.dying || e.to?.dying) && !e.removing) {
        e.removing = true;
        e.ramp.set(0, fade);
      }
    }
    this.#edges = next;
    if (widthChanged) for (const e of this.#edges) this.#resolveEdgeMatrix(e);

    this.#revision = plan.revision;
    this.#rebuildOrder();
    this.#post({ type: 'graph/applied', revision: plan.revision });
  }

  /** Attach or detach assets for a module whose slot→index mapping may have changed. */
  #syncAssets(m: RtModule, indices: Record<string, number>): void {
    for (const slot of m.desc.assetSlots) {
      const idx = indices[slot.id] ?? -1;
      if (m.assetIdx[slot.id] === idx) continue;
      m.assetIdx[slot.id] = idx;
      this.#guard(m, () => m.kernel.attachAsset?.(slot.id, this.#assets.get(idx) ?? null));
    }
  }

  /** Bus width, per-channel capability and offsets for one module's parameters. */
  #applyLanes(params: ModuleParams, cm: CompiledModule, desc: ModuleDescriptor): void {
    params.lanes = this.#channels;
    const specs = params.layout.specs;
    for (let i = 0; i < specs.length; i++) params.laneCapable[i] = desc.channelParams?.(specs[i]!.id) ? 1 : 0;
    const set = new Set<number>();
    for (const l of cm.lanes ?? []) {
      if (params.laneCapable[l.param] !== 1) continue;
      params.setLaneOffsets(l.param, l.offsets);
      set.add(l.param);
    }
    for (let i = 0; i < specs.length; i++) if (!set.has(i) && params.laneSlotOf[i]! >= 0) params.setLaneOffsets(i, null);
  }

  #createModule(cm: CompiledModule, desc: ModuleDescriptor): RtModule {
    const layout = layoutFor(desc, cm.config);
    const params = new ModuleParams(layout, cm.nominal, this.sampleRate, this.maxFrames);
    let kernel = this.#registry.createKernel(cm.type);
    let faulted = false;
    if (!kernel && desc.category === 'modulator') {
      // No audio output: the source runs in the ModulationRuntime; this proxy only feeds it sidechain audio.
      kernel = new ModulatorSidechain(this.#mod, cm.id);
    } else if (!kernel) {
      kernel = new SilentKernel();
      faulted = true;
      this.#post({ type: 'module/fault', moduleId: cm.id, message: `No DSP kernel for "${cm.type}"`, revision: this.#revision });
    }
    const m = new RtModule(cm, desc, kernel, params);
    m.faulted = faulted;
    m.allocateBuses(this.#channels, this.maxFrames);
    this.#guard(m, () => {
      m.kernel.init(this.#kernelContext(cm, desc, params));
      if (cm.state !== null) m.kernel.restoreState?.(cm.state);
    });
    this.#modules.set(m.id, m);
    return m;
  }

  #retire(m: RtModule): void {
    m.dying = true;
    this.#pendingDisposal = true;
    m.rank = m.rank - 0.5; // keep its old position among live modules while fading
  }

  #resolveEdgeMatrix(e: RtEdge): void {
    const srcLanes = e.from ? (e.from.outputs[e.fromPort]?.channels ?? this.#channels) : this.#channels;
    const dstLanes = e.to ? (e.to.inputs[e.toPort]?.channels ?? this.#channels) : this.#channels;
    e.matrix = resolveChannelMatrix(e.mapSpec ?? DEFAULT_MAP, srcLanes, dstLanes);
  }

  /**
   * Processing order over the union of live and fading edges (feedback edges
   * excluded). The union can contain a cycle while a reorder crossfades (old
   * A→B fading out, new B→A fading in). The cycle is broken by ignoring a
   * fading-out edge for sorting: that edge then reads its source's previous
   * quantum for the rest of its fade, which is harmless.
   */
  #rebuildOrder(): void {
    const nodes = [...this.#modules.values()];
    const idx = new Map<RtModule, number>();
    nodes.forEach((m, i) => idx.set(m, i));
    let sortEdges = this.#edges.filter((e) => !e.feedback && e.from && e.to);
    let order: RtModule[] | null = null;
    for (let attempt = 0; attempt <= sortEdges.length; attempt++) {
      order = kahn(nodes, idx, sortEdges);
      if (order) break;
      const breakable = sortEdges.findIndex((e) => e.removing);
      if (breakable < 0) break;
      sortEdges = sortEdges.filter((_, i) => i !== breakable);
    }
    if (!order) order = nodes.slice().sort((a, b) => a.rank - b.rank); // unreachable for validated plans
    this.#order = order;

    for (const m of nodes) m.incoming = m.inputs.map(() => []);
    this.#outputEdges = [];
    for (const e of this.#edges) {
      if (e.to) e.to.incoming[e.toPort]?.push(e);
      else this.#outputEdges.push(e);
    }
    this.#structureDirty = false;
  }

  #guard(m: RtModule, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.#fault(m, `${(err as Error)?.message ?? String(err)}`);
    }
  }

  #fault(m: RtModule, message: string): void {
    if (!m.faulted) {
      m.faulted = true;
      this.#faultCount++;
      this.#post({ type: 'module/fault', moduleId: m.id as never, message, revision: this.#revision });
    }
    for (const b of m.outputs) zeroBus(b);
  }

  /* ======================= audio ======================= */

  /**
   * Render one quantum. `hwIn` holds the node's input lanes (may be empty),
   * `hwOut` the node's output lanes. Writes every sample of hwOut.
   */
  process(hwIn: readonly Float32Array[], hwOut: Float32Array[]): void {
    const t0 = this.#now ? this.#now() : 0;
    const frames = hwOut[0]?.length ?? this.maxFrames;

    // Pending bus-width change waits until the structural gate is silent.
    if (this.#pendingPlan && this.#structGate.idle && this.#structGate.value === 0) {
      const plan = this.#pendingPlan;
      this.#pendingPlan = null;
      this.#applyPlan(plan, 1);
      for (const m of this.#modules.values()) m.params.snap();
      this.#structGate.set(1, this.#ms(STRUCTURAL_FADE_MS));
    }
    if (this.#structureDirty) this.#rebuildOrder();

    // 1. Hardware input → engine input bus.
    if (hwIn.length !== this.#inputMatrixLanes) {
      this.#inputMatrixLanes = hwIn.length;
      this.#inputMatrix = resolveChannelMatrix(this.#inputMapSpec, hwIn.length, this.#channels);
      this.#inMeters.resize(Math.max(1, hwIn.length));
    }
    zeroBus(this.#inputBus);
    if (hwIn.length) {
      mixThroughMatrix(this.#inputMatrix, hwIn, this.#inputBus.data, frames, 1);
      for (let c = 0; c < hwIn.length; c++) this.#inMeters.accumulate(hwIn[c]!, c, frames);
    }
    this.#inMeters.advance(frames);

    // 2. Modulation graph (modulators resolve their own parameters here), then every other module's parameters.
    this.#mod.run(frames, this.#currentFrame);
    for (let i = 0; i < this.#order.length; i++) {
      const m = this.#order[i]!;
      if (!this.#mod.isSource(m.id)) m.params.update(frames);
    }

    // 3. Modules in topological order.
    for (let i = 0; i < this.#order.length; i++) {
      const m = this.#order[i]!;
      this.#runModule(m, frames);
      if (m.emitted.count > 0) this.#mod.moduleEvents(m.id, m.emitted);
      const out = m.outputs[0];
      if (out) {
        const pk = m.peak;
        for (let c = 0; c < out.channels && c < pk.length; c++) {
          const d = out.data[c]!;
          let p = pk[c]!;
          for (let k = 0; k < frames; k++) {
            const a = d[k]! < 0 ? -d[k]! : d[k]!;
            if (a > p) p = a;
          }
          pk[c] = p;
        }
      }
    }

    // 4. Engine output bus.
    zeroBus(this.#outputBus);
    for (let i = 0; i < this.#outputEdges.length; i++) this.#mixEdge(this.#outputEdges[i]!, this.#outputBus, frames);

    // 5. Output stage.
    this.#outputStage(hwOut, frames);
    this.#captureQuantum(hwOut, frames);

    // 6. Edge ramps and structural clean-up.
    this.#advanceEdges(frames);
    for (let i = 0; i < this.#order.length; i++) {
      const m = this.#order[i]!;
      m.events.clear();
      m.emitted.clear();
    }

    this.#currentFrame += frames;

    // 7. CPU and telemetry.
    if (this.#now) {
      const load = (this.#now() - t0) / ((frames / this.sampleRate) * 1000);
      this.#cpuAvg += (load - this.#cpuAvg) * 0.05;
      if (load > this.#cpuPeak) this.#cpuPeak = load;
    }
    if (this.#telemetryInterval > 0) {
      this.#telemetryCounter += frames;
      if (this.#telemetryCounter >= this.#telemetryInterval) {
        this.#telemetryCounter = 0;
        this.#sendTelemetry();
      }
    }
  }

  #mixEdge(e: RtEdge, dst: Bus, frames: number): void {
    const src = e.from ? e.from.outputs[e.fromPort] : this.#inputBus;
    if (!src) return;
    const g0 = e.ramp.value;
    if (e.ramp.idle) {
      if (g0 !== 0) mixThroughMatrix(e.matrix, src.data, dst.data, frames, g0);
    } else {
      // The ramp itself advances once per quantum in #advanceEdges.
      const g1 = e.ramp.peek(frames);
      mixThroughMatrixRamped(e.matrix, src.data, dst.data, frames, g0, (g1 - g0) / frames);
    }
  }

  #runModule(m: RtModule, frames: number): void {
    // Gather inputs.
    for (let p = 0; p < m.inputs.length; p++) {
      const bus = m.inputs[p]!;
      zeroBus(bus);
      const inc = m.incoming[p];
      if (inc) for (let k = 0; k < inc.length; k++) this.#mixEdge(inc[k]!, bus, frames);
    }
    const out = m.outputs[0];
    const inMain = m.inputs[0];
    const fullyBypassed = m.bypass.idle && m.bypass.value === 1;

    if (m.faulted || fullyBypassed) {
      // Pass the main input through (processors), or silence (generators).
      for (const b of m.outputs) zeroBus(b);
      if (out && inMain) copyMapped(inMain, out, frames, 1);
      return;
    }

    const block = m.block;
    block.frames = frames;
    block.currentFrame = this.#currentFrame;
    try {
      m.kernel.process(block);
    } catch (err) {
      this.#fault(m, `process() threw: ${(err as Error)?.message ?? String(err)}`);
      if (out && inMain) copyMapped(inMain, out, frames, 1);
      return;
    }
    for (let o = 0; o < m.outputs.length; o++) {
      if (!busIsFinite(m.outputs[o]!, frames)) {
        this.#fault(m, 'Output contained NaN or Infinity; module quarantined and bypassed.');
        if (out && inMain) copyMapped(inMain, out, frames, 1);
        return;
      }
    }

    // Bypass crossfade: out = out·(1−b) + in·b.
    if (!m.bypass.idle || m.bypass.value !== 0) {
      if (out) {
        let b = m.bypass.value;
        const step = m.bypass.idle ? 0 : (m.bypass.advance(frames) - b) / frames;
        for (let c = 0; c < out.channels; c++) {
          const o = out.data[c]!;
          const src = inMain ? inMain.data[Math.min(c, inMain.channels - 1)] : undefined;
          let bb = b;
          for (let i = 0; i < frames; i++) {
            o[i] = o[i]! * (1 - bb) + (src ? src[i]! * bb : 0);
            bb += step;
          }
        }
      } else {
        m.bypass.advance(frames);
      }
    }
  }

  #outputStage(hwOut: Float32Array[], frames: number): void {
    const width = hwOut.length;
    const M = Math.max(1, Math.min(width, this.#hwUse));
    for (let c = M; c < width; c++) hwOut[c]!.fill(0, 0, frames); // unused node lanes stay silent
    if (M !== this.#hwOut) {
      // The number of output lanes in use changed (output/channels) or the node is narrower. Reallocate.
      this.#hwOut = Math.max(1, M);
      this.#outputMatrix = resolveChannelMatrix(this.#outputMapSpec, this.#channels, this.#hwOut);
      this.#hwBuffers = makeBus(this.#hwOut, this.maxFrames).data;
      this.#dc.resize(this.#hwOut);
      this.#outMeters.resize(this.#hwOut);
    }
    const hw = this.#hwBuffers;
    for (let c = 0; c < M; c++) hw[c]!.fill(0, 0, frames);
    mixThroughMatrix(this.#outputMatrix, this.#outputBus.data, hw, frames, 1);

    if (this.#dcEnabled) for (let c = 0; c < M; c++) this.#dc.process(hw[c]!, c, frames);

    // Gain chain: master × mute × transport × structural gate × panic gate, per sample.
    const ramps = !this.#masterGain.idle || !this.#mute.idle || !this.#transport.idle || !this.#structGate.idle || !this.#panicGate.idle;
    if (this.#panic) {
      for (let c = 0; c < M; c++) hw[c]!.fill(0, 0, frames);
    } else if (ramps) {
      for (let i = 0; i < frames; i++) {
        const g = this.#masterGain.tick() * this.#mute.tick() * this.#transport.tick() * this.#structGate.tick() * this.#panicGate.tick();
        for (let c = 0; c < M; c++) hw[c]![i] = hw[c]![i]! * g;
      }
    } else {
      const g = this.#masterGain.value * this.#mute.value * this.#transport.value * this.#structGate.value * this.#panicGate.value;
      if (g !== 1) for (let c = 0; c < M; c++) {
        const b = hw[c]!;
        for (let i = 0; i < frames; i++) b[i] = b[i]! * g;
      }
    }

    // Clip detection (pre-limiter), then the limiter, then a final hard clip.
    for (let c = 0; c < M; c++) {
      const b = hw[c]!;
      for (let i = 0; i < frames; i++) {
        const x = b[i]!;
        if (x > 1 || x < -1) {
          this.#clipMask |= 1 << Math.min(c, 30);
          break;
        }
      }
    }
    if (this.#limiterEnabled) this.#limiter.process(hw, M, frames);
    for (let c = 0; c < M; c++) {
      const src = hw[c]!;
      const dst = hwOut[c]!;
      for (let i = 0; i < frames; i++) {
        const x = src[i]!;
        dst[i] = x > 1 ? 1 : x < -1 ? -1 : x === x ? x : 0;
      }
      this.#outMeters.accumulate(dst, c, frames);
    }
    this.#outMeters.advance(frames);

    // Transport stop completion.
    if (this.#transportStopping && this.#transport.idle && this.#transport.value === 0) {
      this.#transportStopping = false;
      if (this.#resetOnStop) {
        for (const m of this.#modules.values()) this.#guard(m, () => m.kernel.reset());
        this.#dc.reset();
        this.#limiter.reset();
      }
      this.#post({ type: 'transport/stopped' });
    }
  }

  #advanceEdges(frames: number): void {
    let removed = false;
    for (let i = 0; i < this.#edges.length; i++) {
      const e = this.#edges[i]!;
      if (!e.ramp.idle) e.ramp.advance(frames);
      if (e.removing && e.ramp.idle && e.ramp.value === 0) removed = true;
    }
    if (!removed && !this.#pendingDisposal) return;
    // Rare structural clean-up (allocates): drop finished edges, then dispose modules with no remaining edges.
    if (removed) this.#edges = this.#edges.filter((e) => !(e.removing && e.ramp.idle && e.ramp.value === 0));
    let stillDying = false;
    for (const m of [...this.#modules.values()]) {
      if (!m.dying) continue;
      const stillWired = this.#edges.some((e) => e.from === m || e.to === m);
      if (stillWired) {
        stillDying = true;
      } else {
        this.#guard(m, () => m.kernel.dispose?.());
        this.#modules.delete(m.id);
      }
    }
    this.#pendingDisposal = stillDying;
    this.#structureDirty = true;
  }

  #sendTelemetry(): void {
    const M = this.#hwOut;
    const outPeak = new Float32Array(M);
    const outRms = new Float32Array(M);
    this.#outMeters.readAndClear(outPeak, outRms);
    const inLanes = this.#inMeters.lanes;
    const inPeak = new Float32Array(inLanes);
    const inRms = new Float32Array(inLanes);
    this.#inMeters.readAndClear(inPeak, inRms);
    const reduction = this.#limiter.minGain < 1 ? 20 * Math.log10(this.#limiter.minGain) : 0;
    this.#limiter.minGain = 1;
    let faulted = 0;
    for (const m of this.#modules.values()) if (m.faulted) faulted++;
    const scalars: number[] = [];
    this.#planModules.forEach((m, i) => {
      if (!m?.kernel.writeTelemetry || m.faulted) return;
      const id = m.id;
      const sink: TelemetrySink = {
        analysis: this.#analysisSubs.has(id),
        scalar: (key, value) => {
          scalars.push(i, key, value);
        },
        frame: (key, values, length) => {
          if (!this.#analysisSubs.has(id)) return;
          const data = values.slice(0, length);
          this.#post({ type: 'analysis', module: i, moduleId: id as never, key, data }, [data.buffer]);
        },
      };
      this.#guard(m, () => m.kernel.writeTelemetry!(sink));
    });
    const moduleScalars = new Float64Array(scalars);
    // Modulated values of every modulated parameter, and each connection's current output.
    const act: number[] = [];
    const indexOf = new Map<string, number>();
    this.#planModules.forEach((m, i) => m && indexOf.set(m.id, i));
    this.#mod.forEachTarget((h, param) => {
      const i = indexOf.get(h.id);
      if (i !== undefined) act.push(i, param, h.params.effective[param]!);
    });
    const modActivity = new Float64Array(act);
    const modConnValues = this.#mod.connectionValues();
    const modConnRaw = this.#mod.connectionRaw();
    const { hist: modSourceHist, stats: modSourceStats } = this.#mod.drainSourceTelemetry((id) => indexOf.get(id));
    const lanes = this.#channels;
    const moduleLevels = new Float32Array(this.#planModules.length * lanes);
    this.#planModules.forEach((m, i) => {
      if (!m) return;
      moduleLevels.set(m.peak.subarray(0, lanes), i * lanes);
      m.peak.fill(0);
    });
    this.#post(
      {
        type: 'telemetry',
        frame: this.#currentFrame,
        cpuLoad: this.#cpuAvg,
        cpuPeak: this.#cpuPeak,
        outPeak,
        outRms,
        clipped: this.#clipMask,
        limiterReductionDb: reduction,
        inPeak,
        inRms,
        panic: this.#panic,
        faultedModules: faulted,
        revision: this.#revision,
        moduleLevels,
        moduleLevelLanes: lanes,
        moduleScalars,
        modActivity,
        modConnValues,
        modConnRaw,
        modSourceHist,
        modSourceStats,
      },
      [outPeak.buffer, outRms.buffer, inPeak.buffer, inRms.buffer, moduleLevels.buffer, moduleScalars.buffer, modActivity.buffer, modConnValues.buffer, modConnRaw.buffer, modSourceHist.buffer, modSourceStats.buffer],
    );
    this.#clipMask = 0;
    this.#cpuPeak = 0;
  }
}

/** Copy the main input to the output with channel wrap (bypass or fault pass-through). */
function copyMapped(src: Bus, dst: Bus, frames: number, gain: number): void {
  for (let c = 0; c < dst.channels; c++) {
    const s = src.data[c % Math.max(1, src.channels)];
    const d = dst.data[c]!;
    if (!s) {
      d.fill(0, 0, frames);
      continue;
    }
    for (let i = 0; i < frames; i++) d[i] = s[i]! * gain;
  }
}

function kahn(nodes: RtModule[], idx: Map<RtModule, number>, edges: RtEdge[]): RtModule[] | null {
  const indeg = new Array<number>(nodes.length).fill(0);
  const adj: number[][] = nodes.map(() => []);
  for (const e of edges) {
    const a = idx.get(e.from!);
    const b = idx.get(e.to!);
    if (a === undefined || b === undefined || a === b) continue;
    adj[a]!.push(b);
    indeg[b] = (indeg[b] ?? 0) + 1;
  }
  const ready: number[] = [];
  nodes.forEach((_, i) => {
    if (indeg[i] === 0) ready.push(i);
  });
  const out: RtModule[] = [];
  while (ready.length) {
    ready.sort((x, y) => nodes[x]!.rank - nodes[y]!.rank);
    const n = ready.shift()!;
    out.push(nodes[n]!);
    for (const v of adj[n]!) {
      indeg[v] = (indeg[v] ?? 0) - 1;
      if (indeg[v] === 0) ready.push(v);
    }
  }
  return out.length === nodes.length ? out : null;
}

/** Placeholder kernel for unknown types: outputs silence, and the module is marked faulted. */
/** DSP stand-in for a modulator: forwards its input audio to the source's sidechain. */
class ModulatorSidechain implements DspKernel {
  readonly latencyFrames = 0;
  #mod: ModulationRuntime;
  #id: string;
  constructor(mod: ModulationRuntime, id: string) {
    this.#mod = mod;
    this.#id = id;
  }
  init(): void {}
  configure(): void {}
  reset(): void {}
  process(block: ProcessBlock): void {
    if (block.inputs.length) this.#mod.processSidechain(this.#id, block);
  }
}

class SilentKernel implements DspKernel {
  readonly latencyFrames = 0;
  init(): void {}
  configure(): void {}
  process(block: ProcessBlock): void {
    for (const b of block.outputs) zeroBus(b);
  }
  reset(): void {}
}

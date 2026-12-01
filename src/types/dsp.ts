/**
 * DSP processor contract (Governing Spec §4: initialise, process, reset,
 * update parameters, configure channels, serialise, restore).
 *
 * Kernels are plain TypeScript classes with no Web Audio, DOM or React
 * dependency. The engine runtime runs them inside a single AudioWorkletProcessor;
 * tests run the same classes directly under Node.
 *
 * Real-time rules, which the runtime enforces where it can:
 *  - allocate only in init(), configureChannels(), attachAsset() and restoreState();
 *    never in process()
 *  - never throw out of process(); the runtime also wraps each call and
 *    quarantines a kernel that throws or emits NaN or Infinity (ARCHITECTURE.md §9)
 *  - parameters are read through ParamReader, already modulated and smoothed;
 *    kernels never smooth user-facing parameters themselves, only internal
 *    derived coefficients when needed
 */
import type { JsonValue, Seed } from './common.ts';
import type { ParamReader, ParamLayout } from './parameters.ts';
import type { EventReader, EventWriter } from './events.ts';

/** One set of channel buffers for one port. data.length === channels; each buffer has `frames` samples. */
export interface Bus {
  channels: number;
  data: Float32Array[];
}

export interface KernelInitContext {
  sampleRate: number;
  /** Render quantum size; 128 today. Kernels must not hardcode it. */
  maxFrames: number;
  /** Engine bus width N. */
  channels: number;
  /** Per-instance deterministic seed (patch master seed mixed with the module ID). */
  seed: Seed;
  /** Resolved parameter layout for this instance. */
  layout: ParamLayout;
  /** Module configuration (component count, FFT size, trigger sources and so on). */
  config: Readonly<Record<string, JsonValue>>;
}

export interface ProcessBlock {
  frames: number;
  /** Absolute frame counter of the first frame in this block. */
  currentFrame: number;
  /** One Bus per declared input port, in descriptor order. Unconnected ports are silent buses. */
  inputs: readonly Bus[];
  /** One Bus per declared output port. Kernels must write every sample (no stale data). */
  outputs: Bus[];
  params: ParamReader;
  /** Events addressed to this module this quantum (user triggers, subscribed module events). */
  events: EventReader;
  /** Emit events (loop wrap, onset and so on) for other modules and the UI. */
  emit: EventWriter;
}

/**
 * Decoded audio as the kernel sees it: planar float32 at the context sample
 * rate, owned by the runtime's asset table and shared by every Play instance
 * that references it. No copies are made per instance.
 */
export interface AudioAssetView {
  assetIndex: number;
  sampleRate: number;
  channels: number;
  frames: number;
  data: readonly Float32Array[];
}

/** Imperative, non-parameter commands such as transport, scrub gestures or clearing a delay line. */
export interface ModuleCommand {
  name: string;
  args: readonly number[];
}

/**
 * Small fixed-size numeric telemetry, such as play position, meter values or
 * spectrum frames. The kernel writes into a preallocated sink; the runtime
 * decides when to ship it to the UI.
 */
export interface TelemetrySink {
  /** True while the UI is showing this module's analysis (compute heavy frames only then). */
  readonly analysis: boolean;
  scalar(key: number, value: number): void;
  /** Copies `values` into a preallocated slot; values.length must not exceed the slot size declared by the descriptor. */
  frame(key: number, values: Float32Array, length: number): void;
}

export interface DspKernel {
  init(ctx: KernelInitContext): void;
  /** Bus width or config changed. May reallocate. Called between quanta, never during process(). */
  configure(ctx: KernelInitContext): void;
  process(block: ProcessBlock): void;
  /** Clear internal state (delay lines, phases, envelopes) without reallocating. */
  reset(): void;
  /** Latency added by this kernel in frames (Band and Pitch). Used for reporting and dry/wet alignment. */
  readonly latencyFrames: number;

  handleCommand?(cmd: ModuleCommand): void;
  attachAsset?(slot: string, asset: AudioAssetView | null): void;
  /** Serialisable non-parameter DSP state, such as play position or random generator states. */
  serializeState?(): JsonValue;
  restoreState?(state: JsonValue): void;
  writeTelemetry?(sink: TelemetrySink): void;
  dispose?(): void;
}

export type DspKernelFactory = () => DspKernel;

/**
 * Main thread ↔ engine worklet protocol (ARCHITECTURE.md §5).
 *
 * Transport: the AudioWorkletNode's MessagePort with structured clone, and
 * transferable ArrayBuffers for bulk data (decoded audio, recording chunks,
 * telemetry frames). SharedArrayBuffer is not assumed, because GitHub Pages
 * cannot send the COOP/COEP headers that cross-origin isolation requires. The
 * protocol is shaped so SAB ring buffers can replace telemetry and recording
 * transport later without touching callers.
 *
 * Messages are applied at render-quantum boundaries, in arrival order.
 */
import type { AudioConnectionId, JsonValue, ModConnectionId, ModuleId } from './common.ts';
import type { CompiledGraph } from './graph.ts';
import type { ModConnection } from './modulation.ts';

/** Name the engine processor is registered under (shared by the worklet and the main thread). */
export const ENGINE_PROCESSOR_NAME = 'atelier-field-engine';

/* ---------------- main → worklet ---------------- */

export type EngineCommand =
  /** Apply a new graph revision. Existing module IDs keep their kernels and state; edges crossfade (§6.3). */
  | { type: 'graph/apply'; plan: CompiledGraph; fadeMs: number }
  /** Nominal value change: the fast path for knob drags, with no graph rebuild. */
  | { type: 'param/set'; module: number; param: number; value: number; revision: number }
  /** Batched nominal changes (snapshot recall, randomise). */
  /** Per-channel offsets (normalised −1..1, one per lane) for one parameter; null clears them. */
  | { type: 'param/lanes'; module: number; param: number; offsets: number[] | null; revision: number }
  | { type: 'param/set-many'; module: number; params: Int32Array; values: Float64Array; revision: number }
  /** Edit one modulation connection's settings without recompiling the graph. */
  | { type: 'mod/update'; id: ModConnectionId; connection: ModConnection; revision: number }
  | { type: 'module/bypass'; module: number; bypass: boolean; revision: number }
  | { type: 'module/command'; module: number; name: string; args: number[]; revision: number }
  | { type: 'module/trigger'; module: number; value: number }
  /** Transfer decoded planar float32 audio. The main thread drops its copy afterwards. */
  | { type: 'asset/load'; assetIndex: number; sampleRate: number; channels: ArrayBuffer[]; frames: number }
  | { type: 'asset/release'; assetIndex: number }
  /** Morph runs in the audio thread so it is sample-accurate and survives UI jank (§11). */
  | {
      type: 'morph/start';
      morphId: number;
      durationMs: number;
      /** Flattened targets: module index, param index, from-normalised, to-normalised, behaviour code. */
      targets: Float64Array;
    }
  | { type: 'morph/position'; morphId: number; position: number } // manual morph slider, 0..1
  | { type: 'morph/cancel'; morphId: number }
  | { type: 'output/config'; gainDb: number; mute: boolean; limiter: LimiterConfig; dcBlock: boolean }
  /** Immediate: zeroes the output within one quantum and clears every feedback path and delay line. */
  /** Use the first `count` lanes of the node's output (≤ its width); the rest stay silent. */
  | { type: 'output/channels'; count: number }
  | { type: 'output/panic' }
  /** Leave panic: kernels have already been reset; output fades back in. */
  | { type: 'output/panic-release'; fadeMs: number }
  /**
   * Transport gate in front of the output stage. stop = fade out (optionally
   * resetting kernel state afterwards); start = fade in. Used by
   * AudioEngine.start/stop so the context can be suspended without a click.
   */
  | { type: 'engine/transport'; running: boolean; fadeMs: number; resetOnStop: boolean }
  | { type: 'telemetry/subscribe'; streams: TelemetrySubscription[] }
  /** Ask a module for analysis frames (Viz, Band's spectrum) while its view is visible. */
  | { type: 'analysis/subscribe'; moduleId: string; on: boolean }
  /**
   * Start capturing (M7). `buffers` is the chunk pool (each ≥ channels × chunkFrames × 4 bytes),
   * transferred so the audio thread never allocates. Source: the bus before the output map,
   * the final output as heard, or one module's output (plan index).
   */
  | { type: 'record/start'; recordingId: string; channels: number; chunkFrames: number; source: { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; module: number }; buffers: ArrayBuffer[] }
  /** A chunk buffer handed back after the main thread stored its contents (transferred). */
  | { type: 'record/buffer'; recordingId: string; buffer: ArrayBuffer }
  | { type: 'record/pause'; paused: boolean }
  | { type: 'record/stop' }
  /** Ask modules to serialise kernel state for saving or snapshots. */
  | { type: 'state/request'; requestId: number; modules: number[] };

export interface LimiterConfig {
  enabled: boolean;
  ceilingDb: number;
  releaseMs: number;
}

export type TelemetrySubscription =
  | { kind: 'engine'; maxHz: number } // CPU load, output meters, clip flags
  | { kind: 'module'; module: number; key: number; maxHz: number }
  | { kind: 'mod-activity'; maxHz: number } // modulated values of every modulated parameter
  | { kind: 'analysis'; module: number; maxHz: number }; // Viz frames

/* ---------------- worklet → main ---------------- */

export type EngineReport =
  | {
      type: 'ready';
      sampleRate: number;
      /** Render quantum size observed by the processor. */
      maxFrames: number;
      /** Lanes the node outputs to hardware (M). */
      hardwareOutputChannels: number;
      /** Whether `performance.now()` exists in the worklet scope (CPU measurement accuracy). */
      highResTimer: boolean;
    }
  /** Transport gate reached silence after a stop request; the context can now be suspended safely. */
  | { type: 'transport/stopped' }
  | { type: 'graph/applied'; revision: number }
  /** Decoded audio arrived in the asset table (assetIndex) and is attached to every module referencing it. */
  | { type: 'asset/loaded'; assetIndex: number; frames: number; channels: number }
  /** A kernel threw or produced non-finite output. It was quarantined (output muted, auto-bypassed). */
  | { type: 'module/fault'; moduleId: ModuleId; message: string; revision: number }
  | { type: 'module/event'; moduleId: ModuleId; kind: string; value: number }
  | {
      type: 'telemetry';
      /** Render-quantum time of capture. */
      frame: number;
      cpuLoad: number; // 0..1: process() time ÷ quantum duration, smoothed
      cpuPeak: number; // worst quantum since the last report
      outPeak: Float32Array; // per hardware output lane, post-protection
      outRms: Float32Array;
      /** Bitmask of output lanes whose pre-limiter signal exceeded 0 dBFS since the last report. */
      clipped: number;
      limiterReductionDb: number; // maximum gain reduction since the last report (≤ 0)
      inPeak: Float32Array; // per hardware input lane
      inRms: Float32Array;
      panic: boolean;
      /** Quanta in which at least one kernel was skipped because it had faulted. */
      faultedModules: number;
      /** Plan revision the module indices below refer to. */
      revision: number;
      /**
       * Per-module output peak per lane since the last report, flattened:
       * moduleLevelLanes values per module, in plan order (0 for unused lanes).
       */
      moduleLevels: Float32Array;
      moduleLevelLanes: number;
      /** Modulated values of every modulated parameter: [module, param, value] triples (plan indices). */
      modActivity?: Float64Array;
      /**
       * Current output of every modulation connection after shaping, scaling and smoothing,
       * in plan order (CompiledGraph.modConnections), in units of the destination span (−1..1 typical).
       */
      modConnValues?: Float32Array;
      /** Each connection's native source value (before shaping), plan order: what the source itself is doing. */
      modConnRaw?: Float32Array;
      /**
       * Each modulator's preview trajectory since the last report, one value per quantum:
       * flattened [source plan index, count, v1 … v_count] records.
       */
      modSourceHist?: Float32Array;
      /** Source-level stats: [source plan index, s0, s1, s2, s3] records (Peak: input level, threshold, triggers). */
      modSourceStats?: Float32Array;
      /** Kernel telemetry values (writeTelemetry), as [module index, key, value] triples. */
      moduleScalars?: Float64Array;
    }
  | { type: 'analysis'; module: number; moduleId: string; key: number; data: Float32Array } // transferred
  /** A full (or final partial) chunk: planar, channel c at offset c × chunkFrames (transferred). */
  | { type: 'record/chunk'; recordingId: string; index: number; frames: number; buffer: ArrayBuffer }
  /** Capture ended; every chunk has been posted. `dropped` = frames lost because no buffer was free. */
  | { type: 'record/stopped'; recordingId: string; totalFrames: number; dropped: number }
  | { type: 'morph/progress'; morphId: number; position: number; done: boolean }
  | { type: 'state/response'; requestId: number; states: Array<{ moduleId: ModuleId; state: JsonValue }> }
  | { type: 'edge/dropped'; id: AudioConnectionId; reason: string }
  | { type: 'error'; message: string };

/**
 * Event architecture (Module Reference §12.4). Events are delivered, never
 * polled. Kernels write events into a preallocated per-quantum queue during
 * process(). The runtime routes them to subscribers (Peak trigger inputs, UI
 * telemetry) at the start of the next quantum, so a module event affects
 * modulation one render quantum (128 frames) later. That one-quantum latency
 * is what keeps audio and modulation graphs independent; see ARCHITECTURE.md
 * §6.4.
 */

export type EngineEventKind =
  | 'trigger' // generic trigger (user button, Peak's internal clock)
  | 'onset' // audio-analysis onset or threshold crossing
  | 'loop-wrap' // Play reached a loop boundary
  | 'play-start'
  | 'play-stop'
  | 'mod-threshold' // a modulation source crossed a threshold
  | 'clip'; // a module or the output stage clipped

export interface EngineEvent {
  kind: EngineEventKind;
  /** Index of the emitting module in the compiled plan, or −1 for engine/user. */
  sourceIndex: number;
  /** Frame offset inside the quantum where the event occurred (0..frames−1). */
  frameOffset: number;
  /** Event-specific scalar, such as velocity, level or loop count. */
  value: number;
}

/** Preallocated write side used by kernels inside process(). Never allocates. */
export interface EventWriter {
  emit(kind: EngineEventKind, frameOffset: number, value: number): void;
}

/** Read side handed to subscribers (modulator kernels). */
export interface EventReader {
  readonly count: number;
  kind(i: number): EngineEventKind;
  sourceIndex(i: number): number;
  frameOffset(i: number): number;
  value(i: number): number;
}

/**
 * Where a Peak (or any event-driven modulator) listens. This is stored in the
 * module's config because it references other modules, which is graph data,
 * not a numeric parameter.
 */
export type TriggerSourceRef =
  | { kind: 'user' } // UI trigger button or keyboard shortcut
  | { kind: 'internal' } // the modulator's own clock or probability generator
  | { kind: 'module-event'; moduleId: string; event: EngineEventKind }
  | { kind: 'audio-input' } // the modulator's own sidechain audio port (threshold or onset analysis)
  | { kind: 'mod-source'; moduleId: string; threshold: number; edge: 'rising' | 'falling' | 'both' };

/**
 * Fixed-capacity event queue implementing both sides of the event interfaces
 * (src/types/events.ts). Preallocated; events beyond capacity in one quantum
 * are counted as dropped rather than allocating.
 */
import type { EngineEventKind, EventReader, EventWriter } from '../../types/events.ts';

const KINDS: readonly EngineEventKind[] = ['trigger', 'onset', 'loop-wrap', 'play-start', 'play-stop', 'mod-threshold', 'clip'];
const KIND_CODE = new Map<EngineEventKind, number>(KINDS.map((k, i) => [k, i]));

export class EventQueue implements EventReader, EventWriter {
  #kind: Uint8Array;
  #source: Int32Array;
  #offset: Int32Array;
  #value: Float64Array;
  #count = 0;
  /** The module index stamped on events emitted through this queue (set by the runtime). */
  stampIndex = -1;
  dropped = 0;

  constructor(capacity = 32) {
    this.#kind = new Uint8Array(capacity);
    this.#source = new Int32Array(capacity);
    this.#offset = new Int32Array(capacity);
    this.#value = new Float64Array(capacity);
  }

  get count(): number {
    return this.#count;
  }

  emit(kind: EngineEventKind, frameOffset: number, value: number): void {
    this.push(kind, this.stampIndex, frameOffset, value);
  }

  push(kind: EngineEventKind, sourceIndex: number, frameOffset: number, value: number): void {
    if (this.#count >= this.#kind.length) {
      this.dropped++;
      return;
    }
    const i = this.#count++;
    this.#kind[i] = KIND_CODE.get(kind) ?? 0;
    this.#source[i] = sourceIndex;
    this.#offset[i] = frameOffset;
    this.#value[i] = value;
  }

  kind(i: number): EngineEventKind {
    return KINDS[this.#kind[i]!] ?? 'trigger';
  }
  sourceIndex(i: number): number {
    return this.#source[i]!;
  }
  frameOffset(i: number): number {
    return this.#offset[i]!;
  }
  value(i: number): number {
    return this.#value[i]!;
  }

  clear(): void {
    this.#count = 0;
  }
}

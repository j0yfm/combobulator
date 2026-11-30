/**
 * The parameter abstraction on the main thread: a module instance's resolved
 * layout plus its current nominal values. Pure data handling; it doesn't talk
 * to the engine. Callers (UI, PatchStore) forward changes to AudioEngine.setParam.
 */
import type { ParamLayout, ParamSpec, ParamValues } from '../../types/parameters.ts';
import { fromNormalized, sanitizeValue, toNormalized } from './mapping.ts';

export function buildLayout(specs: readonly ParamSpec[]): ParamLayout {
  const indexOf: Record<string, number> = {};
  specs.forEach((s, i) => {
    if (indexOf[s.id] !== undefined) throw new Error(`Duplicate parameter id "${s.id}"`);
    indexOf[s.id] = i;
  });
  return { specs, indexOf };
}

/** Defaults for every serialisable parameter. */
export function defaultValues(specs: readonly ParamSpec[]): ParamValues {
  const out: ParamValues = {};
  for (const s of specs) if (s.serialization === 'value') out[s.id] = s.default;
  return out;
}

/**
 * Resolve stored values against a layout: fill missing values with defaults,
 * sanitise out-of-range values, and drop nothing. Unknown keys are returned
 * separately so callers can preserve them (Governing Spec §13).
 */
export function resolveValues(
  layout: ParamLayout,
  stored: Readonly<ParamValues>,
): { values: ParamValues; unknown: ParamValues } {
  const values: ParamValues = {};
  const unknown: ParamValues = {};
  for (const s of layout.specs) {
    if (s.serialization !== 'value') continue;
    const v = stored[s.id];
    values[s.id] = v === undefined ? s.default : sanitizeValue(s, v);
  }
  for (const [k, v] of Object.entries(stored)) if (layout.indexOf[k] === undefined) unknown[k] = v;
  return { values, unknown };
}

export class ParameterSet {
  readonly layout: ParamLayout;
  #values: Float64Array;

  constructor(layout: ParamLayout, initial?: Readonly<ParamValues>) {
    this.layout = layout;
    this.#values = new Float64Array(layout.specs.length);
    layout.specs.forEach((s, i) => {
      const v = initial?.[s.id];
      this.#values[i] = v === undefined ? s.default : sanitizeValue(s, v);
    });
  }

  spec(id: string): ParamSpec {
    const i = this.layout.indexOf[id];
    const s = i === undefined ? undefined : this.layout.specs[i];
    if (!s) throw new Error(`Unknown parameter "${id}"`);
    return s;
  }

  get(id: string): number {
    return this.#values[this.#index(id)] ?? 0;
  }

  /** Set a physical value. Returns the sanitised value actually stored. */
  set(id: string, value: number): number {
    const i = this.#index(id);
    const v = sanitizeValue(this.spec(id), value);
    this.#values[i] = v;
    return v;
  }

  getNormalized(id: string): number {
    return toNormalized(this.spec(id), this.get(id));
  }

  setNormalized(id: string, n: number): number {
    return this.set(id, fromNormalized(this.spec(id), n));
  }

  reset(id: string): number {
    return this.set(id, this.spec(id).default);
  }

  /** Values in layout order, for CompiledModule.nominal. */
  toArray(): Float64Array {
    return new Float64Array(this.#values);
  }

  /** Serialisable values only (triggers are excluded). */
  serialize(): ParamValues {
    const out: ParamValues = {};
    this.layout.specs.forEach((s, i) => {
      if (s.serialization === 'value') out[s.id] = this.#values[i] ?? s.default;
    });
    return out;
  }

  #index(id: string): number {
    const i = this.layout.indexOf[id];
    if (i === undefined) throw new Error(`Unknown parameter "${id}"`);
    return i;
  }
}

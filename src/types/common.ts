/**
 * Shared primitive types. Type-only: no runtime code, safe to import from any
 * layer, including the AudioWorkletGlobalScope.
 */

/** Branded string IDs keep module, connection and asset IDs from being mixed up. */
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type ModuleId = Brand<string, 'ModuleId'>;
export type AudioConnectionId = Brand<string, 'AudioConnectionId'>;
export type ModConnectionId = Brand<string, 'ModConnectionId'>;
export type SnapshotId = Brand<string, 'SnapshotId'>;
export type PatchId = Brand<string, 'PatchId'>;
/** Content hash (SHA-256 hex) of the original imported file bytes. */
export type AssetId = Brand<string, 'AssetId'>;
export type RecordingId = Brand<string, 'RecordingId'>;

/** Module type identifier, e.g. "gen", "play", "agitation". Stable across versions. */
export type ModuleTypeId = string;

/** Parameter ID local to a module, e.g. "gain" or "component[3].freq". */
export type ParamId = string;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** 32-bit unsigned seed for the deterministic PRNG (see DSP_NOTES.md, "Random state"). */
export type Seed = number;

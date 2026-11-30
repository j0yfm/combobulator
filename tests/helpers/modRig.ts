/** Runtime rig for modulation tests: a patch document driven through the real runtime like EngineSync does. */
import type { ModConnectionId, ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import type { ModSettingsPatch } from '../../src/core/modulation/connection.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { setParam as setParamCmd, updateModulation } from '../../src/core/patch/commands.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { createHarness, Q, SR } from './harness.ts';

export const SEC = SR / Q;

export function rig(doc: PatchDocument, opts: { assets?: Record<string, [number, Float32Array[]]> } = {}) {
  const h = createHarness({ registry: runtimeRegistry, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 100 }, dcBlock: false });
  const assetMap: Record<string, number> = {};
  Object.entries(opts.assets ?? {}).forEach(([id, [sr, ch]], i) => {
    h.loadAsset(i, sr, ch);
    assetMap[id] = i;
  });
  let cur = doc;
  const apply = () => h.apply(cur.graph, { fadeMs: 1, assets: assetMap });
  apply();
  const param = (moduleId: string, paramId: string) => {
    const mi = h.index!.moduleIndex.get(moduleId)!;
    const m = cur.graph.modules.find((x) => x.id === moduleId)!;
    return { mi, pi: layoutFor(R.get(m.type)!, m.config).indexOf[paramId]! };
  };
  const r = {
    h,
    get doc() {
      return cur;
    },
    effective: (moduleId: string, paramId: string) => h.rt.effectiveValue(moduleId, param(moduleId, paramId).pi),
    set(moduleId: string, paramId: string, value: number) {
      const { mi, pi } = param(moduleId, paramId);
      cur = setParamCmd(cur, R, moduleId as ModuleId, paramId, value).doc;
      h.rt.handle({ type: 'param/set', module: mi, param: pi, value, revision: h.revision });
    },
    apply(next: PatchDocument) {
      cur = next;
      apply();
    },
    update(id: ModConnectionId, patch: ModSettingsPatch) {
      cur = updateModulation(cur, R, id, patch);
      h.rt.handle({ type: 'mod/update', id, connection: cur.graph.modulation.find((c) => c.id === id)!, revision: h.revision });
    },
    command(moduleId: string, name: string, args: number[] = []) {
      h.command(moduleId, name, args);
    },
    index: (connId: string) => h.index!.modIndex!.get(connId)!,
    values: () => Array.from(h.rt.modulation.connectionValues()),
    raw: () => Array.from(h.rt.modulation.connectionRaw()),
    quanta: (n: number) => h.render(n),
    seconds: (s: number) => h.render(Math.round(s * SEC)),
    /** Per-quantum native values of one connection over `seconds`. */
    rawTrace(connId: string, seconds: number): number[] {
      const out: number[] = [];
      const i = r.index(connId);
      for (let k = 0; k < Math.round(seconds * SEC); k++) {
        h.render(1);
        out.push(h.rt.modulation.connectionRaw()[i]!);
      }
      return out;
    },
  };
  return r;
}

export function corr(a: number[], b: number[]): number {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb || 1);
}

/** Rising crossings of `thr` (onsets), as quantum indices. */
export function onsets(x: number[], thr: number): number[] {
  const out: number[] = [];
  for (let k = 1; k < x.length; k++) if (x[k]! > thr && x[k - 1]! <= thr) out.push(k);
  return out;
}

export const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
export const sd = (x: number[]) => {
  const m = mean(x);
  return Math.sqrt(mean(x.map((v) => (v - m) ** 2)));
};

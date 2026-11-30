/**
 * Modulation indicator under a modulated parameter's fader:
 *   track        the parameter's full range
 *   band         the range the modulation can reach from the nominal value
 *   white tick   nominal value (also the fader's fill)
 *   bright dot   effective value right now (engine telemetry, ~30 Hz)
 *   badge        number of connections; opens the connection editor
 */
import { useRef } from 'react';
import type { ModuleId } from '../../types/common.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import type { ModConnection } from '../../types/modulation.ts';
import { toNormalized } from '../../core/parameters/mapping.ts';
import { modulationRange } from '../../core/modulation/math.ts';
import { formatValue } from '../../core/parameters/format.ts';
import { useFrame } from '../raf.ts';
import { engine } from '../../app/engine.ts';
import type { ModUi } from './ModContext.ts';

export function ModBand({ ui, moduleId, spec, nominal, conns }: { ui: ModUi; moduleId: ModuleId; spec: ParamSpec; nominal: number; conns: ModConnection[] }) {
  const dot = useRef<HTMLSpanElement>(null);
  const [lo, hi] = modulationRange(spec, nominal, conns, ui.polarityOf);
  const nl = toNormalized(spec, lo);
  const nh = toNormalized(spec, hi);
  const nn = toNormalized(spec, nominal);
  const active = conns.filter((c) => c.enabled && !ui.inactive.has(c.id));
  const color = active[0] ? ui.colorOf(active[0].sourceId) : '#777';
  useFrame(() => {
    const el = dot.current;
    if (!el) return;
    const v = engine.getModulatedValue(moduleId, spec.id);
    if (v === undefined) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = '1';
    el.style.left = `${toNormalized(spec, v) * 100}%`;
    el.title = `Effective: ${formatValue(spec, v)}`;
  });
  return (
    <div className="mod-band-row">
      <div
        className="mod-band"
        title={`Nominal ${formatValue(spec, nominal)} · modulation reaches ${formatValue(spec, lo)} … ${formatValue(spec, hi)}`}
        style={{ ['--mod-color' as string]: color }}
      >
        <span className="mod-range" style={{ left: `${nl * 100}%`, width: `${Math.max(0.5, (nh - nl) * 100)}%` }} />
        <span className="mod-nominal" style={{ left: `${nn * 100}%` }} />
        <span ref={dot} className="mod-live" />
      </div>
      <button
        type="button"
        className={`mod-badge${active.length < conns.length ? ' partial' : ''}`}
        style={{ ['--mod-color' as string]: color }}
        title={`${conns.length} modulation connection${conns.length === 1 ? '' : 's'}: click to edit`}
        aria-label={`Edit modulation of ${spec.label} (${conns.length})`}
        onClick={(e) => ui.openEditor(moduleId, spec.id, e.currentTarget)}
      >
        ◈{conns.length > 1 ? conns.length : ''}
      </button>
    </div>
  );
}

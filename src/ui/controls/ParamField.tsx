/** Chooses the right control for a ParamSpec: fader, toggle, segmented choice or select. */
import type { ParamSpec } from '../../types/parameters.ts';
import { useContext } from 'react';
import { Fader } from './Fader.tsx';
import { ModuleIdContext, useModUi } from '../modulation/ModContext.ts';
import { ModBand } from '../modulation/ModBand.tsx';

export interface ParamFieldProps {
  spec: ParamSpec;
  value: number;
  onChange: (value: number) => void;
  onGestureEnd?: () => void;
  label?: string;
  disabled?: boolean;
}

/**
 * A parameter control. Inside a module card it is also a modulation target:
 * it highlights during modulation assignment, accepts a dropped modulation
 * handle, and shows the modulation band (nominal, range, live value) when modulated.
 */
export function ParamField(props: ParamFieldProps) {
  const ui = useModUi();
  const moduleId = useContext(ModuleIdContext);
  const control = <ParamControl {...props} />;
  if (!ui || !moduleId) return control;
  const { spec } = props;
  const conns = ui.connectionsTo(moduleId, spec.id);
  const eligible = spec.modulation.eligible && spec.serialization === 'value';
  const source = ui.assigning ?? ui.dragging?.sourceId ?? null;
  let cls = 'pf';
  let title: string | undefined;
  if (source && eligible) {
    const v = ui.validity(moduleId, spec.id);
    cls += v.ok ? ' mod-ok' : ' mod-no';
    if (!v.ok) title = v.message;
  }
  if (conns.length) cls += ' modulated';
  return (
    <div
      className={cls}
      title={title}
      data-mod-target={eligible ? `${moduleId}|${spec.id}` : undefined}
      onPointerDownCapture={(e) => {
        if (!ui.assigning || !eligible) return;
        // Assign mode: a click connects instead of moving the control.
        e.preventDefault();
        e.stopPropagation();
        if (ui.validity(moduleId, spec.id).ok) ui.assignTo(moduleId, spec.id);
      }}
      onKeyDownCapture={(e) => {
        // Keyboard equivalent of the click in assign mode (M8): Enter or Space on a focused control.
        if (!ui.assigning || !eligible || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        e.stopPropagation();
        if (ui.validity(moduleId, spec.id).ok) ui.assignTo(moduleId, spec.id);
      }}
      onClickCapture={(e) => {
        if (ui.assigning && eligible) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {control}
      {conns.length > 0 && <ModBand ui={ui} moduleId={moduleId} spec={spec} nominal={props.value} conns={conns} />}
    </div>
  );
}

function ParamControl(props: ParamFieldProps) {
  const { spec, value, onChange, label, disabled } = props;
  const name = label ?? spec.shortLabel ?? spec.label;

  if (spec.type === 'boolean') {
    const on = value >= 0.5;
    return (
      <button
        type="button"
        className={`toggle${on ? ' on' : ''}`}
        aria-pressed={on}
        disabled={disabled}
        title={spec.description}
        onClick={() => onChange(on ? 0 : 1)}
      >
        {name}
      </button>
    );
  }

  if (spec.type === 'enum') {
    const opts = spec.options ?? [];
    if (opts.length <= 3) {
      return (
        <div className="segmented" role="radiogroup" aria-label={spec.label} title={spec.description}>
          <span className="seg-label">{name}</span>
          {opts.map((o, i) => (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={Math.round(value) === spec.min + i}
              className={Math.round(value) === spec.min + i ? 'on' : ''}
              disabled={disabled}
              onClick={() => onChange(spec.min + i)}
            >
              {o}
            </button>
          ))}
        </div>
      );
    }
    return (
      <label className="select-field" title={spec.description}>
        <span>{name}</span>
        <select value={Math.round(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
          {opts.map((o, i) => (
            <option key={o} value={spec.min + i}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return <Fader {...props} />;
}

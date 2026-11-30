/** Chooses the right control for a ParamSpec: fader, toggle, segmented choice or select. */
import type { ParamSpec } from '../../types/parameters.ts';
import { Fader } from './Fader.tsx';

export interface ParamFieldProps {
  spec: ParamSpec;
  value: number;
  onChange: (value: number) => void;
  onGestureEnd?: () => void;
  label?: string;
  disabled?: boolean;
}

export function ParamField(props: ParamFieldProps) {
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

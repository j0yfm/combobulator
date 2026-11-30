/** Fallback module view: ungrouped parameters, then each group in a disclosure. */
import type { ModuleViewProps } from './moduleView.ts';
import { ParamField } from '../controls/ParamField.tsx';

export function GenericView({ module, layout, setParam, endGesture }: ModuleViewProps) {
  const groups = new Map<string, typeof layout.specs[number][]>();
  const loose: typeof layout.specs[number][] = [];
  for (const s of layout.specs) {
    if (s.type === 'trigger') continue;
    if (s.group) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
    else loose.push(s);
  }
  const field = (s: (typeof loose)[number]) => (
    <ParamField key={s.id} spec={s} value={module.params[s.id] ?? s.default} onChange={(v) => setParam(s.id, v)} onGestureEnd={endGesture} />
  );
  return (
    <div className="params">
      {loose.map(field)}
      {[...groups].map(([g, specs]) => (
        <details key={g} className="param-group">
          <summary>{g}</summary>
          {specs.map(field)}
        </details>
      ))}
    </div>
  );
}

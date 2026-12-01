/**
 * States panel (Governing Spec §12; Module Reference §14–16):
 *   Morph      patch snapshots (capture, recall, rename, duplicate, update,
 *              reorder, export, delete) and the morph control: two ends, a
 *              position slider, play/stop, duration, curve and mode.
 *   Module     one module's snapshots (incl. export/import and "morph to"),
 *              its parameter locks and selected-parameter randomisation.
 *   Randomise  patch and modulation randomisation: intensity, seed, which
 *              modules take part, what happens to modulation.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ModuleId, SnapshotId } from '../../types/common.ts';
import type { MorphCurve, MorphMode, PatchDocument } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import { layoutFor } from '../../core/graph/registry.ts';
import { formatValue } from '../../core/parameters/format.ts';
import { freshSeed } from '../../core/patch/randomize.ts';
import { downloadBlob, type Actions } from '../../app/actions.ts';
import type { MorphController, MorphEnd } from '../../app/morph.ts';
import type { LibraryController } from '../../app/library.ts';
import { notify } from '../notices.ts';

type Tab = 'morph' | 'module' | 'random';

interface Props {
  doc: PatchDocument;
  registry: DescriptorRegistry;
  actions: Actions;
  morph: MorphController;
  library: LibraryController;
  onClose: () => void;
}

const CURVES: MorphCurve[] = ['linear', 'smooth', 'exponential'];
const MODES: Array<{ id: MorphMode; label: string; title: string }> = [
  { id: 'once', label: 'once', title: 'Move to the far end, then stop' },
  { id: 'pingpong', label: 'ping-pong', title: 'Back and forth between the two ends until stopped' },
  { id: 'wander', label: 'wander', title: 'An endless walk: each leg morphs to another patch snapshot, chosen with the patch seed' },
];

const keyEnd = (k: string): MorphEnd => (k === 'current' ? { kind: 'current' } : { kind: 'patch', id: k as SnapshotId });

function Rename({ name, onDone }: { name: string; onDone: (n: string | null) => void }) {
  return (
    <input
      className="grow"
      autoFocus
      defaultValue={name}
      aria-label="New name"
      onBlur={(e) => onDone(e.target.value.trim() && e.target.value !== name ? e.target.value : null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') onDone(null);
      }}
    />
  );
}

/* =============================== Morph tab =============================== */

function MorphTab({ doc, actions, morph, library }: Props) {
  const mo = useSyncExternalStore(morph.subscribe, morph.getStatus);
  const [a, setA] = useState('current');
  const [b, setB] = useState<string>(doc.snapshots[doc.snapshots.length - 1]?.id ?? '');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState('');

  // Keep the chosen ends valid as snapshots come and go.
  const ids = doc.snapshots.map((s) => s.id as string);
  const validA = a === 'current' || ids.includes(a) ? a : 'current';
  const validB = ids.includes(b) ? b : (ids[ids.length - 1] ?? '');
  useEffect(() => {
    if (validA !== a) setA(validA);
    if (validB !== b) setB(validB);
  }, [validA, validB, a, b]);

  const pair = (na = validA, nb = validB) => (nb && na !== nb ? morph.setPair(keyEnd(na), keyEnd(nb)) : false);
  // Plan the pair when it changes and no other morph is running.
  useEffect(() => {
    if (!mo.running && validB && validA !== validB) pair(validA, validB);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validA, validB]);

  const capture = () => {
    const id = actions.snapPatch(newName || undefined);
    setNewName('');
    if (id) {
      setB(id);
      notify('Snapshot captured', 'info');
    }
  };
  const sum = mo.summary;
  const seconds = doc.settings.morphDurationMs / 1000;

  return (
    <>
      <section className="sp-section">
        <div className="sp-row">
          <input className="grow" placeholder="Snapshot name (optional)" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && capture()} aria-label="New snapshot name" />
          <button type="button" onClick={capture} data-testid="snap-patch" title="Capture the whole patch: modules, parameters, connections and modulation">
            + Capture state
          </button>
        </div>
        <ul className="snap-list" data-testid="patch-snaps">
          {doc.snapshots.length === 0 && <li className="dim">No snapshots yet. Capture a state, change things, capture another, then morph between them.</li>}
          {doc.snapshots.map((s, i) => (
            <li key={s.id} className={`snap-item${s.id === validB ? ' is-b' : ''}${s.id === validA ? ' is-a' : ''}`} data-testid="patch-snap">
              <div className="sp-row">
                {renaming === s.id ? (
                  <Rename
                    name={s.name}
                    onDone={(n) => {
                      setRenaming(null);
                      if (n) actions.renamePatchSnap(s.id, n);
                    }}
                  />
                ) : (
                  <button type="button" className="snap-name grow" onDoubleClick={() => setRenaming(s.id)} onClick={() => actions.recallPatchSnap(s.id)} title="Recall instantly (double-click to rename)">
                    {s.name}
                  </button>
                )}
                <span className="dim">{s.graph.modules.length} mod{s.extra ? ' ⚠' : ''}</span>
                <button type="button" className="toggle small" onClick={() => morph.morphTo({ kind: 'patch', id: s.id })} title={`Morph from the current state to this one over ${seconds} s`} data-testid="snap-morph-to">
                  morph →
                </button>
              </div>
              <div className="pb-actions">
                <button type="button" className={`toggle small${s.id === validA ? ' on' : ''}`} onClick={() => setA(s.id)} title="Use as morph end A">
                  A
                </button>
                <button type="button" className={`toggle small${s.id === validB ? ' on' : ''}`} onClick={() => setB(s.id)} title="Use as morph end B">
                  B
                </button>
                <button type="button" className="toggle small" onClick={() => setRenaming(s.id)}>
                  rename
                </button>
                <button type="button" className="toggle small" onClick={() => actions.duplicatePatchSnap(s.id)}>
                  duplicate
                </button>
                <button type="button" className="toggle small" onClick={() => actions.updatePatchSnap(s.id)} title="Overwrite with the current state">
                  update
                </button>
                <button type="button" className="toggle small" disabled={i === 0} onClick={() => actions.movePatchSnap(s.id, i - 1)} aria-label="Move up">
                  ↑
                </button>
                <button type="button" className="toggle small" disabled={i === doc.snapshots.length - 1} onClick={() => actions.movePatchSnap(s.id, i + 1)} aria-label="Move down">
                  ↓
                </button>
                <button
                  type="button"
                  className="toggle small"
                  title="Download this snapshot as a patch file of its own"
                  onClick={() => {
                    const r = library.exportSnapshotAsPatch(s.id);
                    downloadBlob(new Blob([r.text], { type: 'application/json' }), r.fileName);
                  }}
                >
                  export
                </button>
                <button type="button" className="toggle small" onClick={() => actions.deletePatchSnap(s.id)} title="Delete (undo with Ctrl+Z)">
                  delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="sp-section morph" data-testid="morph-panel">
        <h3>Morph</h3>
        <div className="sp-row">
          <label className="tb-field">
            A
            <select value={validA} onChange={(e) => setA(e.target.value)} aria-label="Morph start">
              <option value="current">current state</option>
              {doc.snapshots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="tb-field">
            B
            <select value={validB} onChange={(e) => setB(e.target.value)} aria-label="Morph target" disabled={!doc.snapshots.length}>
              {doc.snapshots.length === 0 && <option value="">(capture a snapshot)</option>}
              {doc.snapshots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="sp-row morph-slider">
          <span className="dim">{mo.ready ? mo.a : 'A'}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={mo.position}
            disabled={!validB || validA === validB}
            className="grow"
            aria-label="Morph position"
            data-testid="morph-position"
            onPointerDown={() => !mo.ready && pair()}
            onChange={(e) => morph.scrub(Number(e.target.value))}
          />
          <span className="dim">{mo.ready ? mo.b : 'B'}</span>
          <span className="num">{Math.round(mo.position * 100)}%</span>
        </div>
        <div className="sp-row">
          {mo.running ? (
            <button type="button" className="toggle on" onClick={() => morph.stop()} data-testid="morph-stop">
              ■ stop
            </button>
          ) : (
            <button type="button" disabled={!validB || validA === validB} onClick={() => (mo.ready || pair()) && morph.play()} data-testid="morph-play" title="Run the morph over the duration (Esc stops it)">
              ▶ {mo.position >= 0.999 ? 'back to A' : 'morph'}
            </button>
          )}
          <label className="tb-field" title="Morph duration">
            <input
              type="number"
              min={0}
              max={600}
              step={0.5}
              value={seconds}
              style={{ width: '5em' }}
              aria-label="Morph duration in seconds"
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) actions.setMorphSettings({ morphDurationMs: Math.max(0, Math.min(600, v)) * 1000 });
              }}
            />
            s
          </label>
          <select value={doc.settings.morphCurve} onChange={(e) => actions.setMorphSettings({ morphCurve: e.target.value as MorphCurve })} aria-label="Morph curve" title="How time maps to position">
            {CURVES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select value={doc.settings.morphMode} onChange={(e) => actions.setMorphSettings({ morphMode: e.target.value as MorphMode })} aria-label="Morph mode">
            {MODES.map((m) => (
              <option key={m.id} value={m.id} title={m.title}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        {sum && (
          <p className="dim morph-summary" data-testid="morph-summary">
            {sum.params} parameter{sum.params === 1 ? '' : 's'} glide
            {sum.modsIn || sum.modsOut ? ` · modulation: ${sum.modsIn} fade in, ${sum.modsOut} fade out` : ''}
            {sum.modulesIn.length ? ` · adds ${sum.modulesIn.join(', ')}` : ''}
            {sum.modulesOut.length ? ` · removes ${sum.modulesOut.join(', ')}` : ''}
            {sum.configChanges.length ? ` · reconfigures ${sum.configChanges.join(', ')}` : ''}
            {sum.channels ? ` · ${sum.channels[0]} → ${sum.channels[1]} channels` : ''}
            {sum.modulesIn.length || sum.modulesOut.length || sum.configChanges.length || sum.channels || sum.modsIn || sum.modsOut ? '. Structural changes crossfade at the midpoint.' : ''}
            {mo.running && mo.legs ? ` · leg ${mo.legs + 1}` : ''}
          </p>
        )}
        {mo.message && <p className="dim">{mo.message}</p>}
      </section>
    </>
  );
}

/* =============================== Module tab =============================== */

function ModuleTab({ doc, registry, actions, morph, initialModule }: Props & { initialModule: ModuleId | null }) {
  const [sel, setSel] = useState<ModuleId | null>(initialModule ?? doc.graph.modules[0]?.id ?? null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const m = doc.graph.modules.find((x) => x.id === sel) ?? doc.graph.modules[0];
  useEffect(() => setPicked(new Set()), [m?.id]);
  const desc = m ? registry.get(m.type) : undefined;
  const specs = useMemo(() => (m && desc ? layoutFor(desc, m.config).specs.filter((s) => s.serialization === 'value' && s.type !== 'trigger') : []), [m, desc]);
  if (!m || !desc) return <p className="dim">The patch has no modules.</p>;
  const locked = new Set(doc.random.locked[m.id] ?? []);
  const skipped = doc.random.skipModules.includes(m.id);
  const q = filter.trim().toLowerCase();
  const shown = q ? specs.filter((s) => s.label.toLowerCase().includes(q) || (s.group ?? '').toLowerCase().includes(q) || s.id.toLowerCase().includes(q)) : specs;
  let lastGroup: string | undefined;

  return (
    <>
      <div className="sp-row">
        <select className="grow" value={m.id} onChange={(e) => setSel(e.target.value as ModuleId)} aria-label="Module" data-testid="module-select">
          {doc.graph.modules.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({registry.get(x.type)?.displayName ?? x.type})
            </option>
          ))}
        </select>
      </div>

      <section className="sp-section">
        <h3>{m.name} snapshots</h3>
        <div className="sp-row">
          <button type="button" onClick={() => actions.snapModule(m.id) && notify(`Snapshot of ${m.name} captured`, 'info')} data-testid="snap-module" title="Capture this module's parameters, settings, audio file and incoming modulation">
            + Capture
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} title="Add a snapshot file exported from a module of the same type">
            Import…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void actions.importModuleSnap(m.id, f);
            }}
          />
        </div>
        <ul className="snap-list" data-testid="module-snaps">
          {m.snapshots.length === 0 && <li className="dim">No snapshots of this module yet.</li>}
          {m.snapshots.map((s) => (
            <li key={s.id} className="snap-item" data-testid="module-snap">
              <div className="sp-row">
                {renaming === s.id ? (
                  <Rename
                    name={s.name}
                    onDone={(n) => {
                      setRenaming(null);
                      if (n) actions.renameModuleSnap(m.id, s.id, n);
                    }}
                  />
                ) : (
                  <button type="button" className="snap-name grow" onDoubleClick={() => setRenaming(s.id)} onClick={() => actions.recallModuleSnap(m.id, s.id)} title="Recall instantly (double-click to rename)">
                    {s.name}
                  </button>
                )}
                {s.modulation.length > 0 && <span className="dim" title="Incoming modulation connections stored with the snapshot">◎{s.modulation.length}</span>}
                <button type="button" className="toggle small" onClick={() => morph.morphTo({ kind: 'module', moduleId: m.id, id: s.id })} title={`Morph this module to the snapshot over ${doc.settings.morphDurationMs / 1000} s`}>
                  morph →
                </button>
              </div>
              <div className="pb-actions">
                <button type="button" className="toggle small" onClick={() => setRenaming(s.id)}>
                  rename
                </button>
                <button type="button" className="toggle small" onClick={() => actions.duplicateModuleSnap(m.id, s.id)}>
                  duplicate
                </button>
                <button type="button" className="toggle small" onClick={() => actions.updateModuleSnap(m.id, s.id)} title="Overwrite with the module's current state">
                  update
                </button>
                <button type="button" className="toggle small" onClick={() => actions.exportModuleSnap(m.id, s.id)} title="Download as a .snapshot.json file">
                  export
                </button>
                <button type="button" className="toggle small" onClick={() => actions.deleteModuleSnap(m.id, s.id)}>
                  delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="sp-section">
        <h3>Randomise {m.name}</h3>
        <div className="sp-row">
          <button type="button" onClick={() => actions.randomize(m.id)} data-testid="rand-module" title="Parameter-aware randomisation of this module (locked parameters stay)">
            ⚄ Module
          </button>
          <button type="button" disabled={!picked.size} onClick={() => actions.randomize(m.id, { only: picked })} data-testid="rand-selected" title="Randomise only the ticked parameters">
            ⚄ Selected ({picked.size})
          </button>
          <button type="button" className={`toggle small${skipped ? ' on' : ''}`} aria-pressed={skipped} onClick={() => actions.toggleSkip(m.id)} title="Leave this module out when the whole patch is randomised">
            skip in patch
          </button>
        </div>
        <div className="sp-row">
          <input className="grow" type="search" placeholder="Filter parameters" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter parameters" />
          <span className="dim">{locked.size} locked</span>
        </div>
        <ul className="param-list" data-testid="param-list">
          {shown.map((s) => {
            const head = s.group && s.group !== lastGroup ? s.group : null;
            lastGroup = s.group;
            const isLocked = locked.has(s.id);
            return (
              <li key={s.id} className={isLocked ? 'locked' : undefined}>
                {head && <div className="param-group dim">{head}</div>}
                <div className="sp-row">
                  <label className="grow param-pick">
                    <input
                      type="checkbox"
                      checked={picked.has(s.id)}
                      onChange={() =>
                        setPicked((p) => {
                          const n = new Set(p);
                          if (n.has(s.id)) n.delete(s.id);
                          else n.add(s.id);
                          return n;
                        })
                      }
                    />
                    {s.label}
                    {!s.randomization.enabled && <span className="dim" title="Not randomised by default (ticking it randomises it anyway)"> ·</span>}
                  </label>
                  <span className="dim param-val">{formatValue(s, m.params[s.id] ?? s.default)}</span>
                  <button type="button" className={`icon lock${isLocked ? ' on' : ''}`} aria-pressed={isLocked} aria-label={`${isLocked ? 'Unlock' : 'Lock'} ${s.label}`} title={isLocked ? 'Locked: randomisation never changes it' : 'Lock against randomisation'} onClick={() => actions.toggleLock(m.id, s.id)} data-testid="lock">
                    {isLocked ? '🔒' : '🔓'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

/* =============================== Randomise tab =============================== */

function RandomTab({ doc, registry, actions }: Props) {
  const r = doc.random;
  const [seedText, setSeedText] = useState('');
  const seed = () => {
    const v = Number(seedText);
    return seedText.trim() && Number.isFinite(v) ? v >>> 0 : freshSeed();
  };
  const go = (fn: (s: number) => boolean, what: string) => {
    const s = seed();
    if (fn(s)) notify(`${what} (seed ${s}). Ctrl+Z undoes it.`, 'info');
  };
  const lockCount = Object.values(r.locked).reduce((n, l) => n + l.length, 0);

  return (
    <>
      <section className="sp-section">
        <div className="sp-row">
          <label className="grow tb-field" title="How far randomisation moves from the current state">
            intensity
            <input type="range" min={0} max={1} step={0.01} value={r.intensity} className="grow" aria-label="Randomisation intensity" data-testid="rand-intensity" onChange={(e) => actions.setRandomSettings({ intensity: Number(e.target.value) })} onPointerUp={actions.endGesture} />
            <span className="num">{Math.round(r.intensity * 100)}%</span>
          </label>
        </div>
        <div className="sp-row">
          <label className="tb-field grow" title="Leave empty for a new random seed each time. The same seed from the same state gives the same result.">
            seed
            <input className="grow" inputMode="numeric" placeholder="new each time" value={seedText} onChange={(e) => setSeedText(e.target.value.replace(/[^\d]/g, ''))} aria-label="Randomisation seed" data-testid="rand-seed" />
          </label>
          {r.lastSeed !== null && (
            <button type="button" className="toggle small" onClick={() => setSeedText(String(r.lastSeed))} title="Use the seed of the last randomisation (undo first to repeat it exactly)">
              last: {r.lastSeed}
            </button>
          )}
        </div>
        <div className="sp-row">
          <button type="button" onClick={() => go((s) => actions.randomizePatch({ seed: s }), 'Patch randomised')} data-testid="rand-patch">
            ⚄ Randomise patch
          </button>
          <button type="button" onClick={() => go((s) => actions.randomizeModulation({ seed: s }), 'Modulation randomised')} data-testid="rand-mod" title="Change only modulation connections (amount, offset, polarity; and new ones if 'add' is above 0)">
            ⚄ Modulation only
          </button>
        </div>
      </section>

      <section className="sp-section">
        <h3>Modulation</h3>
        <label className="sp-row">
          <input type="checkbox" checked={r.modulation.vary} onChange={(e) => actions.setRandomSettings({ modulation: { ...r.modulation, vary: e.target.checked } })} />
          <span className="grow">vary existing connections (amount, offset, polarity)</span>
        </label>
        <label className="sp-row tb-field" title="Chance per modulator of adding one new connection to a random eligible parameter">
          add new
          <input type="range" min={0} max={1} step={0.05} value={r.modulation.add} className="grow" aria-label="Chance of new modulation connections" onChange={(e) => actions.setRandomSettings({ modulation: { ...r.modulation, add: Number(e.target.value) } })} onPointerUp={actions.endGesture} />
          <span className="num">{Math.round(r.modulation.add * 100)}%</span>
        </label>
      </section>

      <section className="sp-section">
        <h3>Taking part</h3>
        <ul className="param-list">
          {doc.graph.modules.map((m) => {
            const skip = r.skipModules.includes(m.id);
            const n = r.locked[m.id]?.length ?? 0;
            return (
              <li key={m.id}>
                <label className="sp-row">
                  <input type="checkbox" checked={!skip} onChange={() => actions.toggleSkip(m.id)} aria-label={`Include ${m.name}`} />
                  <span className="grow">{m.name}</span>
                  <span className="dim">{registry.get(m.type)?.displayName ?? m.type}{n ? ` · ${n} locked` : ''}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="sp-row">
          <span className="grow dim">Lock parameters in the Module tab. Levels and output gains are never randomised unless you pick them.</span>
          <button type="button" className="toggle small" disabled={!lockCount} onClick={() => actions.setRandomSettings({ locked: {} })}>
            clear {lockCount} lock{lockCount === 1 ? '' : 's'}
          </button>
        </div>
      </section>
    </>
  );
}

export function StatesPanel(props: Props) {
  const [tab, setTab] = useState<Tab>('morph');
  return (
    <aside className="side-panel states-panel" role="dialog" aria-label="Snapshots, morphing and randomisation" data-testid="states-panel">
      <header className="sp-head">
        <div className="sp-tabs" role="tablist">
          {(
            [
              ['morph', 'States & morph'],
              ['module', 'Module'],
              ['random', 'Randomise'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={`toggle small${tab === id ? ' on' : ''}`} onClick={() => setTab(id)} data-testid={`tab-${id}`}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="icon close" aria-label="Close" onClick={props.onClose}>
          ×
        </button>
      </header>
      <div className="sp-body">
        {tab === 'morph' && <MorphTab {...props} />}
        {tab === 'module' && <ModuleTab {...props} initialModule={null} />}
        {tab === 'random' && <RandomTab {...props} />}
      </div>
    </aside>
  );
}


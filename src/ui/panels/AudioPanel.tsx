/**
 * Audio panel (M7): recordings and audio files.
 *   Recordings  what to record, record / pause / stop with time and levels,
 *               storage left; every recording with rename, notes, preview,
 *               download as WAV (16/24-bit PCM or 32-bit float, any common rate,
 *               all channels), "Save as…" (streams to disk where supported),
 *               "→ Play" and delete.
 *   Files       audio files stored in this browser: import, what uses them,
 *               rename, download the original, "→ Play", delete; files the open
 *               patch is missing, with relink.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AssetRef, PatchDocument } from '../../types/patch.ts';
import type { RecordingRecord, WavFormat } from '../../types/storage.ts';
import type { RecorderController, RecordSource } from '../../app/recorder.ts';
import { formatDuration, safeName } from '../../app/recorder.ts';
import type { AssetManager } from '../../app/assets.ts';
import type { LibraryController } from '../../app/library.ts';
import { downloadBlob, type Actions } from '../../app/actions.ts';
import { WAV_FORMATS } from '../../audio/recording/wav.ts';
import { notify } from '../notices.ts';
import { channelColor } from '../channels.ts';
import { useFrame } from '../raf.ts';

type Tab = 'rec' | 'files';
const RATES = [0, 44100, 48000, 88200, 96000];

function bytes(n: number): string {
  return n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

const dbfs = (x: number) => (x <= 1e-6 ? '−∞' : (20 * Math.log10(x)).toFixed(1));

interface Props {
  doc: PatchDocument;
  recorder: RecorderController;
  assets: AssetManager;
  library: LibraryController;
  actions: Actions;
  onClose: () => void;
}

/* ---------------- recording controls ---------------- */

function RecordControls({ doc, recorder }: Pick<Props, 'doc' | 'recorder'>) {
  const st = useSyncExternalStore(recorder.subscribe, recorder.getStatus);
  const [name, setName] = useState('');
  const active = st.state === 'recording' || st.state === 'paused' || st.state === 'stopping';
  const timeRef = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    const s = recorder.getStatus();
    if (timeRef.current) timeRef.current.textContent = formatDuration(s.sampleRate ? s.frames / s.sampleRate : 0);
  });
  const srcValue = st.source.kind === 'module' ? `module:${st.source.moduleId}` : st.source.kind;
  const pickSource = (v: string) => recorder.setSource(v.startsWith('module:') ? { kind: 'module', moduleId: v.slice(7) } : ({ kind: v } as RecordSource));
  return (
    <section className="sp-section" data-testid="record-controls">
      <div className="sp-row">
        <label className="tb-field grow">
          record
          <select value={srcValue} disabled={active} onChange={(e) => pickSource(e.target.value)} aria-label="What to record" data-testid="rec-source" className="grow">
            <option value="output">output: what you hear (after volume and limiter)</option>
            <option value="bus">bus: all {doc.audio.channels} channels, before the output map and volume</option>
            {doc.graph.modules.map((m) => (
              <option key={m.id} value={`module:${m.id}`}>
                module: {m.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!active && <input placeholder="Name (optional; date and time otherwise)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Recording name" />}
      <div className="sp-row">
        {!active ? (
          <button type="button" className="rec-btn" onClick={() => void recorder.start({ name }).then((ok) => ok && setName(''))} disabled={st.state === 'starting'} data-testid="rec-start">
            ● Record
          </button>
        ) : (
          <>
            <button type="button" className="rec-btn on" onClick={() => void recorder.stop()} disabled={st.state === 'stopping'} data-testid="rec-stop">
              ■ Stop
            </button>
            <button type="button" className={`toggle${st.state === 'paused' ? ' on' : ''}`} onClick={() => recorder.pause(st.state !== 'paused')} disabled={st.state === 'stopping'} data-testid="rec-pause">
              {st.state === 'paused' ? '▶ Resume' : '❚❚ Pause'}
            </button>
          </>
        )}
        <span className={`rec-time${active ? ' live' : ''}`} ref={timeRef} data-testid="rec-time">
          0:00.0
        </span>
        <span className="dim grow">{active ? `${st.channels} ch · ${(st.sampleRate / 1000).toFixed(1)} kHz · ${st.state}` : st.secondsLeft !== null ? `about ${formatDuration(st.secondsLeft).replace(/\.\d$/, '')} of storage left` : ''}</span>
      </div>
      {active && (
        <div className="rec-meters" aria-label="Recording peak per channel">
          {st.peak.map((p, c) => (
            <span key={c} className="rec-meter" title={`channel ${c + 1}: peak ${dbfs(p)} dBFS`}>
              <span style={{ width: `${Math.max(0, Math.min(1, (20 * Math.log10(Math.max(p, 1e-6)) + 60) / 60)) * 100}%`, background: p > 1 ? 'var(--danger)' : channelColor(c) }} />
            </span>
          ))}
        </div>
      )}
      {active && (st.overs > 0 || st.dropped > 0 || st.backlogSec > 4) && (
        <p className="warn-text">
          {st.overs > 0 ? `${st.overs} samples above 0 dBFS (kept in 32-bit float; clipped in PCM exports). ` : ''}
          {st.dropped > 0 ? `${st.dropped} frames lost (the page was too busy). ` : ''}
          {st.backlogSec > 4 ? `Storage is ${st.backlogSec.toFixed(0)} s behind.` : ''}
        </p>
      )}
      {st.error && !active && <p className="warn-text">{st.error}</p>}
    </section>
  );
}

/* ---------------- recordings list ---------------- */

function RecordingRow({ r, recorder, actions, fmt, rate, dither }: { r: RecordingRecord; recorder: RecorderController; actions: Actions; fmt: WavFormat; rate: number; dither: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);
  const live = r.state === 'recording' || r.state === 'paused';
  const sec = r.frames / r.sampleRate;
  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const opts = { format: fmt, sampleRate: rate || r.sampleRate, dither };
  const download = () =>
    run('exporting…', async () => {
      const { blob, fileName, result } = await recorder.exportBlob(r.id, opts);
      downloadBlob(blob, fileName);
      if (result.clipped) notify(`${result.clipped} samples were clipped at full scale in this ${fmt === 'pcm16' ? '16' : '24'}-bit export (the recording itself keeps them; export 32-bit float to keep them).`, 'warning');
    });
  const saveAs = () =>
    run('saving…', async () => {
      const w = window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<{ createWritable(): Promise<{ write(d: Uint8Array): Promise<void>; close(): Promise<void> }> }> };
      const handle = await w.showSaveFilePicker!({ suggestedName: `${safeName(r.name)}.wav`, types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }] }).catch(() => null);
      if (!handle) return;
      const out = await handle.createWritable();
      await recorder.export(r.id, opts, { write: (p) => out.write(p) });
      await out.close();
      notify(`Saved ${safeName(r.name)}.wav`, 'info');
    });
  const canSaveAs = typeof window !== 'undefined' && 'showSaveFilePicker' in window;
  return (
    <li className="pb-item" data-testid="recording" data-recording-id={r.id}>
      <div className="sp-row">
        {renaming ? (
          <input
            className="grow"
            autoFocus
            defaultValue={r.name}
            aria-label="New name"
            onBlur={(e) => {
              setRenaming(false);
              if (e.target.value.trim() && e.target.value !== r.name) void recorder.rename(r.id, e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <b className="grow rec-name" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
            {live ? '● ' : ''}
            {r.name}
          </b>
        )}
        <span className="num">{live ? 'recording…' : formatDuration(sec)}</span>
      </div>
      {!live && <div className="pb-meta dim">
        {new Date(r.createdAt).toLocaleString()} · {r.channels} ch · {(r.sampleRate / 1000).toFixed(1)} kHz · {r.sourceLabel} · {bytes(r.frames * r.channels * 4)} · peak {dbfs(Math.max(0, ...r.peak))} dBFS
        {r.patchName ? ` · from “${r.patchName}”` : ''}
      </div>}
      {(r.state === 'recovered' || r.overs > 0 || r.dropped > 0) && (
        <div className="warn-text">
          {r.state === 'recovered' ? 'Recovered after the page closed while recording (the last seconds may be missing). ' : ''}
          {r.overs > 0 ? `${r.overs} samples above 0 dBFS. ` : ''}
          {r.dropped > 0 ? `${r.dropped} frames lost while recording.` : ''}
        </div>
      )}
      {preview && <audio src={preview} controls autoPlay className="rec-preview" />}
      {!live && (
        <div className="pb-actions">
          <button type="button" className="toggle small" disabled={!!busy} onClick={download} data-testid="rec-download" title={`Download as ${WAV_FORMATS.find((f) => f.id === fmt)!.label} WAV${rate ? ` at ${rate} Hz` : ''}`}>
            download
          </button>
          {canSaveAs && (
            <button type="button" className="toggle small" disabled={!!busy} onClick={saveAs} title="Choose where to save; streams straight to disk (best for long recordings)">
              save as…
            </button>
          )}
          <button
            type="button"
            className="toggle small"
            disabled={!!busy}
            data-testid="rec-preview"
            onClick={() =>
              preview
                ? setPreview(null)
                : run('preparing…', async () => {
                    const { blob } = await recorder.exportBlob(r.id, { format: 'pcm16', sampleRate: r.sampleRate, dither: true, channels: r.channels > 2 ? [0, 1] : undefined });
                    setPreview(URL.createObjectURL(blob));
                  })
            }
            title={r.channels > 2 ? 'Listen (first two channels)' : 'Listen'}
          >
            {preview ? 'close' : 'listen'}
          </button>
          <button
            type="button"
            className="toggle small"
            disabled={!!busy}
            data-testid="rec-to-play"
            onClick={() =>
              run('loading…', async () => {
                const ref = await recorder.toAsset(r.id);
                const id = actions.loadIntoPlay(ref);
                if (id) notify(`“${r.name}” is loaded in Play`, 'info');
              })
            }
            title="Load into a Play module (the first one, or a new one) to process it"
          >
            → Play
          </button>
          <button type="button" className="toggle small" onClick={() => setRenaming(true)}>
            rename
          </button>
          <button type="button" className={`toggle small${open ? ' on' : ''}`} onClick={() => setOpen(!open)}>
            notes
          </button>
          {confirm ? (
            <>
              <button type="button" className="toggle small on warn" onClick={() => run('deleting…', () => recorder.remove(r.id))} data-testid="rec-confirm-delete">
                delete for good?
              </button>
              <button type="button" className="toggle small" onClick={() => setConfirm(false)}>
                keep
              </button>
            </>
          ) : (
            <button type="button" className="toggle small" onClick={() => setConfirm(true)} data-testid="rec-delete">
              delete
            </button>
          )}
          {busy && <span className="dim">{busy}</span>}
        </div>
      )}
      {open && (
        <div className="rec-notes">
          <textarea rows={2} defaultValue={r.notes} placeholder="Notes" onBlur={(e) => void recorder.setMeta(r.id, { notes: e.target.value })} aria-label="Recording notes" />
          <input defaultValue={r.tags.join(', ')} placeholder="tags, comma separated" onBlur={(e) => void recorder.setMeta(r.id, { tags: e.target.value.split(',') })} aria-label="Recording tags" />
        </div>
      )}
    </li>
  );
}

function RecordingsTab(p: Props) {
  const st = useSyncExternalStore(p.recorder.subscribe, p.recorder.getStatus);
  const [fmt, setFmt] = useState<WavFormat>('pcm24');
  const [rate, setRate] = useState(0);
  const [dither, setDither] = useState(true);
  return (
    <>
      <RecordControls doc={p.doc} recorder={p.recorder} />
      <section className="sp-section">
        <h3>Export as</h3>
        <div className="sp-row">
          <select value={fmt} onChange={(e) => setFmt(e.target.value as WavFormat)} aria-label="WAV format" data-testid="rec-format">
            {WAV_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Export sample rate" data-testid="rec-rate">
            {RATES.map((r) => (
              <option key={r} value={r}>
                {r ? `${r} Hz` : 'recorded rate'}
              </option>
            ))}
          </select>
          {fmt === 'pcm16' && (
            <label className="sp-row" title="Triangular dither: replaces truncation distortion with a little noise">
              <input type="checkbox" checked={dither} onChange={(e) => setDither(e.target.checked)} />
              dither
            </label>
          )}
        </div>
        <p className="dim">WAV, every recorded channel. Recordings are stored as 32-bit float, so any format can be exported later.</p>
      </section>
      <ul className="pb-list" data-testid="recordings">
        {st.recordings.length === 0 && <li className="dim">No recordings yet. Press ● Record (here or in the top bar) and play.</li>}
        {st.recordings.map((r) => (
          <RecordingRow key={r.id} r={r} recorder={p.recorder} actions={p.actions} fmt={fmt} rate={rate} dither={dither} />
        ))}
      </ul>
    </>
  );
}

/* ---------------- files ---------------- */

function FilesTab({ doc, assets, actions, library, recorder }: Props) {
  const [, tick] = useState(0);
  useEffect(() => assets.subscribe(() => tick((n) => n + 1)), [assets]);
  const [list, setList] = useState<Array<{ ref: AssetRef; importedAt: number; bytes: number }>>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [unused, setUnused] = useState<string[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const relinkRef = useRef<HTMLInputElement>(null);
  const [relinking, setRelinking] = useState<string | null>(null);
  const reload = () => void assets.list().then(setList);
  useEffect(reload, [assets, doc.assets]);
  const rec = useSyncExternalStore(recorder.subscribe, recorder.getStatus);
  const usedBy = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const mod of doc.graph.modules) for (const b of Object.values(mod.assets ?? {})) if (b) m.set(b.assetId, [...(m.get(b.assetId) ?? []), mod.name]);
    return m;
  }, [doc]);
  const stored = new Set(list.map((l) => l.ref.id));
  const missing = doc.assets.filter((a) => !stored.has(a.id) || assets.info(a.id)?.state === 'missing');
  const fromRecording = new Map(rec.recordings.filter((r) => r.assetId).map((r) => [r.assetId!, r.name]));

  const findUnused = async () => {
    const used = new Set<string>();
    for (const p of library.getStatus().patches) {
      const j = await library.exportJson(p.id);
      if (j) for (const m of j.text.matchAll(/"assetId":\s*"([^"]+)"/g)) used.add(m[1]!);
    }
    for (const a of doc.assets) used.add(a.id);
    setUnused(list.filter((l) => !used.has(l.ref.id)).map((l) => l.ref.id));
  };

  return (
    <>
      <section className="sp-section">
        <div className="sp-row">
          <button type="button" onClick={() => fileRef.current?.click()} data-testid="files-import">
            Import audio files…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*,.wav,.aif,.aiff,.flac,.mp3,.ogg,.m4a"
            multiple
            hidden
            data-testid="files-import-input"
            onChange={async (e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              for (const f of files) {
                try {
                  await assets.importFile(f);
                } catch (err) {
                  notify((err as Error).message, 'error');
                }
              }
              if (files.length) notify(`Imported ${files.length} file${files.length > 1 ? 's' : ''}`, 'info');
              reload();
            }}
          />
          <button type="button" className="toggle small" onClick={() => void findUnused()} title="Find stored files no saved patch uses">
            find unused
          </button>
        </div>
        <p className="dim">Files are stored in this browser (original bytes) and identified by their content, so the same file is stored once. Patches refer to them by that ID and keep the file name for relinking.</p>
      </section>

      {missing.length > 0 && (
        <section className="sp-section" data-testid="files-missing">
          <h3>Missing in this patch</h3>
          {missing.map((a) => (
            <div key={a.id} className="sp-row">
              <span className="warn-text grow">
                {a.fileName} ({a.durationSec.toFixed(1)} s, {a.channels} ch) · used by {usedBy.get(a.id)?.join(', ') ?? 'a snapshot'}
              </span>
              <button
                type="button"
                className="toggle small"
                onClick={() => {
                  setRelinking(a.id);
                  relinkRef.current?.click();
                }}
                data-testid="files-relink"
              >
                relink…
              </button>
            </div>
          ))}
          <input
            ref={relinkRef}
            type="file"
            accept="audio/*,.wav,.aif,.aiff,.flac,.mp3,.ogg,.m4a"
            hidden
            data-testid="files-relink-input"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f && relinking && (await actions.relinkAsset(relinking, f))) notify(`Relinked to ${f.name}`, 'info');
              setRelinking(null);
              reload();
            }}
          />
        </section>
      )}

      {unused && (
        <section className="sp-section">
          <div className="sp-row">
            <span className="grow">{unused.length ? `${unused.length} file${unused.length > 1 ? 's' : ''} not used by any saved patch.` : 'Every stored file is used by a patch.'}</span>
            {unused.length > 0 && (
              <button
                type="button"
                className="toggle small warn"
                onClick={async () => {
                  for (const id of unused) await assets.remove(id);
                  notify(`Removed ${unused.length} unused file${unused.length > 1 ? 's' : ''}`, 'info');
                  setUnused(null);
                  reload();
                }}
              >
                remove them
              </button>
            )}
          </div>
        </section>
      )}

      <ul className="pb-list" data-testid="files">
        {list.length === 0 && <li className="dim">No audio files stored yet.</li>}
        {list.map(({ ref, importedAt, bytes: size }) => {
          const users = usedBy.get(ref.id);
          return (
            <li key={ref.id} className="pb-item" data-testid="file" data-asset-id={ref.id}>
              <div className="sp-row">
                <b className="grow">{ref.fileName}</b>
                <span className="num">{formatDuration(ref.durationSec)}</span>
              </div>
              <div className="pb-meta dim">
                {ref.channels} ch · {(ref.sampleRate / 1000).toFixed(1)} kHz · {bytes(size)} · imported {new Date(importedAt).toLocaleDateString()}
                {users ? ` · in this patch: ${users.join(', ')}` : ''}
                {fromRecording.has(ref.id) ? ` · from recording “${fromRecording.get(ref.id)}”` : ''}
              </div>
              <div className="pb-actions">
                <button type="button" className="toggle small" onClick={() => actions.loadIntoPlay(ref)} data-testid="file-to-play">
                  → Play
                </button>
                <button
                  type="button"
                  className="toggle small"
                  onClick={() => {
                    const n = prompt('File name', ref.fileName);
                    if (n && n !== ref.fileName) {
                      void assets.renameStored(ref.id, n).then(reload);
                      if (doc.assets.some((a) => a.id === ref.id)) actions.renameAssetRef(ref.id, n);
                    }
                  }}
                >
                  rename
                </button>
                <button
                  type="button"
                  className="toggle small"
                  onClick={async () => {
                    const b = await assets.storedBytes(ref.id);
                    if (b) downloadBlob(new Blob([b.bytes as BlobPart], { type: b.mimeType }), ref.fileName);
                  }}
                >
                  download
                </button>
                {confirm === ref.id ? (
                  <>
                    <button
                      type="button"
                      className="toggle small on warn"
                      onClick={async () => {
                        setConfirm(null);
                        await assets.remove(ref.id);
                        reload();
                      }}
                      data-testid="file-confirm-delete"
                    >
                      {users ? `delete (used by ${users.join(', ')})?` : 'delete for good?'}
                    </button>
                    <button type="button" className="toggle small" onClick={() => setConfirm(null)}>
                      keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="toggle small" onClick={() => setConfirm(ref.id)} data-testid="file-delete">
                    delete
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function AudioPanel(props: Props) {
  const [tab, setTab] = useState<Tab>('rec');
  return (
    <aside className="side-panel audio-panel" role="dialog" aria-label="Recordings and audio files" data-testid="audio-panel">
      <header className="sp-head">
        <div className="sp-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'rec'} className={`toggle small${tab === 'rec' ? ' on' : ''}`} onClick={() => setTab('rec')} data-testid="tab-recordings">
            Recordings
          </button>
          <button type="button" role="tab" aria-selected={tab === 'files'} className={`toggle small${tab === 'files' ? ' on' : ''}`} onClick={() => setTab('files')} data-testid="tab-files">
            Audio files
          </button>
        </div>
        <button type="button" className="icon close" aria-label="Close" onClick={props.onClose}>
          ×
        </button>
      </header>
      <div className="sp-body">{tab === 'rec' ? <RecordingsTab {...props} /> : <FilesTab {...props} />}</div>
    </aside>
  );
}


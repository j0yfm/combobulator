/**
 * Module card: header (ports, grip, name, type, actions), activity meter and
 * parameters. The grip is the drag handle for reordering (HTML5 drag and
 * drop); Alt+←/→ on a focused card does the same from the keyboard.
 */
import { ChannelParams } from './ChannelParams.tsx';
import { memo, useState } from 'react';
import type { ModuleId } from '../../types/common.ts';
import type { ModuleInstance } from '../../types/graph.ts';
import { layoutFor } from '../../core/graph/registry.ts';
import { viewFor } from '../../modules/registry.views.ts';
import { useWorkspace } from './WorkspaceContext.tsx';
import { Port } from './Port.tsx';
import { ModuleMeter } from '../visualization/ModuleMeter.tsx';
import { assets, engine } from '../../app/engine.ts';
import type { ModuleServices } from './moduleView.ts';
import { ModuleIdContext, useModUi } from '../modulation/ModContext.ts';

export const MODULE_DRAG_TYPE = 'application/x-atelier-module';

const CATEGORY_LABEL: Record<string, string> = { generator: 'GEN', processor: 'PROC', modulator: 'MOD', analysis: 'ANA' };

export const ModuleCard = memo(function ModuleCard({ module, index, total }: { module: ModuleInstance; index: number; total: number }) {
  const ws = useWorkspace();
  const modUi = useModUi();
  const desc = ws.registry.get(module.type);
  const [renaming, setRenaming] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  if (!desc) return null;
  const layout = layoutFor(desc, module.config);
  const View = viewFor(module.type);
  const id = module.id as ModuleId;
  const services: ModuleServices = {
    command: (name, args = []) => void engine.sendModuleCommand(id, name, args),
    scalar: (key) => engine.getModuleScalar(id, key),
    levels: () => engine.getModuleLevels(id),
    asset: (slot) => {
      const b = module.assets[slot] ?? null;
      const ref = b ? (ws.doc.assets.find((a) => a.id === b.assetId) ?? null) : null;
      return { ref, fileName: b?.fileName ?? null, info: b ? assets.info(b.assetId) : undefined };
    },
    loadFile: (slot, file) => ws.actions.loadFile(id, slot, file),
    clearAsset: (slot) => void ws.actions.setAsset(id, slot, null),
    subscribeAssets: assets.subscribe,
    assetVersion: assets.getVersion,
    randomize: () => void ws.actions.randomize(id),
    subscribeAnalysis: () => engine.subscribeAnalysis(id),
    analysis: (key) => engine.getAnalysis(id, key),
  };
  const selected = ws.selectedModule === id;
  const isModulator = desc.category === 'modulator';
  const modCount = isModulator ? ws.doc.graph.modulation.filter((c) => c.sourceId === id).length : 0;
  const isConnected = (dir: 'in' | 'out', port: string) =>
    ws.doc.graph.audio.some((c) => {
      const e = dir === 'in' ? c.to : c.from;
      return e.kind === 'module' && e.moduleId === id && e.port === port;
    });

  return (
    <section
      className={`card${module.bypass ? ' bypassed' : ''}${selected ? ' selected' : ''}${module.collapsed ? ' collapsed' : ''}`}
      data-module={id}
      aria-label={`${module.name} (${desc.displayName})`}
      tabIndex={0}
      onFocus={() => ws.setSelectedModule(id)}
      onPointerDown={() => ws.setSelectedModule(id)}
      onPointerEnter={() => isModulator && modUi?.setHoverSource(id)}
      onPointerLeave={() => isModulator && modUi?.hoverSource === id && modUi.setHoverSource(null)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.altKey && e.key === 'ArrowLeft' && index > 0) {
          e.preventDefault();
          ws.actions.move(id, index - 1);
        } else if (e.altKey && e.key === 'ArrowRight' && index < total - 1) {
          e.preventDefault();
          ws.actions.move(id, index + 1);
        }
      }}
    >
      <header className="card-head">
        <div className="ports-in">
          {desc.inputs.map((p) => (
            <Port key={p.id} endpoint={{ kind: 'module', moduleId: id, port: p.id }} dir="in" label={`${module.name} ${p.label}`} connected={isConnected('in', p.id)} />
          ))}
        </div>
        <span
          className="grip"
          draggable
          title="Drag to reorder (or Alt+←/→ with the card focused)"
          aria-hidden="true"
          onDragStart={(e) => {
            e.dataTransfer.setData(MODULE_DRAG_TYPE, id);
            e.dataTransfer.setData('text/plain', module.name);
            e.dataTransfer.effectAllowed = 'move';
            // Insert slots ignore the pointer (so wires between cards stay clickable) except during a module drag.
            document.body.classList.add('dragging-module');
          }}
          onDragEnd={() => document.body.classList.remove('dragging-module')}
        >
          ⠿
        </span>
        {renaming ? (
          <input
            className="rename"
            autoFocus
            defaultValue={module.name}
            aria-label="Module name"
            onBlur={(e) => {
              ws.actions.rename(id, e.target.value);
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <h3 className="name" title="Double-click to rename" onDoubleClick={() => setRenaming(true)}>
            {module.name}
          </h3>
        )}
        <button type="button" className="badge" title={desc.description} aria-expanded={showInfo} onClick={() => setShowInfo((s) => !s)}>
          {CATEGORY_LABEL[desc.category] ?? desc.category}
        </button>
        <div className="card-actions">
          <button
            type="button"
            className={`icon bypass${module.bypass ? ' on' : ''}`}
            aria-pressed={module.bypass}
            title={module.bypass ? 'Bypassed: click to activate' : 'Bypass'}
            onClick={() => ws.actions.setBypass(id, !module.bypass)}
          >
            ⏻
          </button>
          <button type="button" className="icon" title="Randomise parameters (parameter-aware; undo with Ctrl+Z)" aria-label={`Randomise ${module.name}`} onClick={() => ws.actions.randomize(id)}>
            ⚄
          </button>
          <button type="button" className="icon" title="Duplicate" aria-label={`Duplicate ${module.name}`} onClick={() => ws.actions.duplicate(id)}>
            ⧉
          </button>
          <button
            type="button"
            className="icon"
            title={module.collapsed ? 'Expand' : 'Collapse'}
            aria-expanded={!module.collapsed}
            aria-label={`${module.collapsed ? 'Expand' : 'Collapse'} ${module.name}`}
            onClick={() => ws.actions.setCollapsed(id, !module.collapsed)}
          >
            {module.collapsed ? '▸' : '▾'}
          </button>
          <button type="button" className="icon danger" title="Remove (undo with Ctrl+Z)" aria-label={`Remove ${module.name}`} onClick={() => ws.actions.remove(id)}>
            ×
          </button>
        </div>
        <div className="ports-out">
          {isModulator && modUi && (
            <button
              type="button"
              className={`mod-handle${modUi.assigning === id ? ' on' : ''}`}
              data-mod-source={id}
              style={{ ['--mod-color' as string]: modUi.colorOf(id) }}
              title={`Modulation output: drag onto any control to modulate it, or click to assign by clicking controls (${modCount} destination${modCount === 1 ? '' : 's'})`}
              aria-label={`${module.name} modulation output (${modCount} destinations)`}
              aria-pressed={modUi.assigning === id}
              onPointerDown={(e) => modUi.beginSourceDrag(id, e)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  modUi.toggleAssign(id);
                }
              }}
            >
              ◎{modCount > 0 ? <sub>{modCount}</sub> : null}
            </button>
          )}
          {desc.outputs.map((p) => (
            <Port key={p.id} endpoint={{ kind: 'module', moduleId: id, port: p.id }} dir="out" label={`${module.name} ${p.label}`} connected={isConnected('out', p.id)} />
          ))}
        </div>
      </header>
      <ModuleMeter engine={engine} moduleId={id} label={module.name} />
      {showInfo && (
        <p className="card-info">
          <strong>{desc.displayName}</strong>: {desc.description}
        </p>
      )}
      {!module.collapsed && (
        <ModuleIdContext.Provider value={id}>
        <View
          module={module}
          desc={desc}
          layout={layout}
          channels={ws.doc.audio.channels}
          setParam={(paramId, value) => ws.actions.setParam(id, paramId, value)}
          endGesture={ws.actions.endGesture}
          setConfig={(patch) => ws.actions.setConfig(id, patch)}
          services={services}
        />
        </ModuleIdContext.Provider>
      )}
      {!module.collapsed && <ChannelParams module={module} desc={desc} layout={layout} channels={ws.doc.audio.channels} labels={ws.doc.audio.labels} setLaneOffsets={(mid, pid, o) => void ws.actions.setLaneOffsets(mid, pid, o)} />}
      <div className="card-move">
        <button type="button" className="icon" disabled={index === 0} title="Move left" aria-label={`Move ${module.name} left`} onClick={() => ws.actions.move(id, index - 1)}>
          ◂
        </button>
        <button type="button" className="icon" disabled={index >= total - 1} title="Move right" aria-label={`Move ${module.name} right`} onClick={() => ws.actions.move(id, index + 1)}>
          ▸
        </button>
      </div>
    </section>
  );
});

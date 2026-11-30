/**
 * Shared workspace interaction state: connection dragging and pending
 * click-to-connect, selection, and the validity map that highlights legal
 * targets while connecting.
 */
import { createContext, useContext } from 'react';
import type { AudioConnectionId, ModuleId } from '../../types/common.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { Actions } from '../../app/actions.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import type { PortRef } from './ports.ts';

export interface ConnectState {
  from: PortRef;
  /** Pointer position in client coordinates (drag mode). */
  x: number;
  y: number;
  /** 'drag' while the pointer is held; 'pending' after a click (click-to-connect). */
  mode: 'drag' | 'pending';
  /** key → whether connecting to that port is legal (with the reason when not). */
  validity: Map<string, { ok: boolean; message?: string }>;
}

export interface WorkspaceCtx {
  doc: PatchDocument;
  registry: DescriptorRegistry;
  actions: Actions;
  connecting: ConnectState | null;
  beginConnect: (port: PortRef, e: React.PointerEvent) => void;
  selectedWire: AudioConnectionId | null;
  setSelectedWire: (id: AudioConnectionId | null) => void;
  selectedModule: ModuleId | null;
  setSelectedModule: (id: ModuleId | null) => void;
  /** Bumped whenever layout may have changed (wire positions recomputed). */
  layoutVersion: number;
  bumpLayout: () => void;
}

export const WorkspaceContext = createContext<WorkspaceCtx | null>(null);

export function useWorkspace(): WorkspaceCtx {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace outside WorkspaceContext');
  return ctx;
}

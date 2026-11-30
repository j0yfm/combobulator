/**
 * Modulation UI state shared by the workspace, cards, parameter fields and
 * the wire overlay. The modulation engine itself lives in core/ and audio/;
 * this is presentation state only (assign mode, drag, editor, highlighting).
 */
import { createContext, useContext } from 'react';
import type { ModConnectionId, ModuleId } from '../../types/common.ts';
import type { ModConnection, ModPolarity } from '../../types/modulation.ts';

export interface ModEditorTarget {
  moduleId: ModuleId;
  paramId: string;
  /** Connection to scroll to / highlight, when opened from a modulator's destination list. */
  focus?: ModConnectionId;
  /** Screen rectangle of the element that opened the editor (positioning). */
  anchor: { x: number; y: number; w: number; h: number };
}

export interface ModUi {
  /** Modulator in click-to-assign mode (parameters highlight; clicking one connects it). */
  assigning: ModuleId | null;
  /** Live drag from a modulator's handle (client coordinates). */
  dragging: { sourceId: ModuleId; x: number; y: number } | null;
  hoverSource: ModuleId | null;
  editor: ModEditorTarget | null;
  showAll: boolean;
  beginSourceDrag(sourceId: ModuleId, e: React.PointerEvent): void;
  toggleAssign(sourceId: ModuleId): void;
  stopAssign(): void;
  /** Connect the assigning (or dragged) source to a parameter. */
  assignTo(moduleId: ModuleId, paramId: string): void;
  /** Whether the current source may modulate this parameter (assign mode highlighting). */
  validity(moduleId: ModuleId, paramId: string): { ok: boolean; message?: string };
  openEditor(moduleId: ModuleId, paramId: string, anchor: Element, focus?: ModConnectionId): void;
  closeEditor(): void;
  setHoverSource(id: ModuleId | null): void;
  setShowAll(on: boolean): void;
  colorOf(sourceId: string): string;
  /** Connections into one parameter (enabled or not), and the ones that can't run (with reasons). */
  connectionsTo(moduleId: string, paramId: string): ModConnection[];
  inactive: ReadonlyMap<string, string>;
  polarityOf(c: ModConnection): ModPolarity;
}

export const ModUiContext = createContext<ModUi | null>(null);
/** The module whose parameters are being rendered (set by ModuleCard). */
export const ModuleIdContext = createContext<ModuleId | null>(null);

export const useModUi = () => useContext(ModUiContext);

/** Source colours: distinct from the amber audio wires and the cyan manual wires. */
export const MOD_COLORS = ['#b388ff', '#ff7ab6', '#7ce0a5', '#ffb86b', '#6fc3ff', '#e6e36f', '#ff8f73', '#9fa8ff'];

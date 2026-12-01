import type { ComponentType } from 'react';
import type { JsonObject } from '../../types/common.ts';
import type { ModuleInstance } from '../../types/graph.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ParamLayout } from '../../types/parameters.ts';
import type { AssetRef } from '../../types/patch.ts';
import type { AssetInfo } from '../../app/assets.ts';

/** Engine and asset access for views that need more than parameters (Play's transport, meters). */
export interface ModuleServices {
  /** Send a module command (for example Play's 'play', 'seek' [fraction]). */
  command(name: string, args?: number[]): void;
  /** Latest kernel telemetry scalar (polled; use inside a frame loop). */
  scalar(key: number): number | undefined;
  /** Latest output peak per lane. */
  levels(): Float32Array | undefined;
  /** The file bound to an asset slot, and its load state. */
  asset(slot: string): { ref: AssetRef | null; fileName: string | null; info: AssetInfo | undefined };
  loadFile(slot: string, file: File): Promise<boolean>;
  clearAsset(slot: string): void;
  /** Re-render hook for asset state changes. */
  subscribeAssets(listener: () => void): () => void;
  assetVersion(): number;
  randomize(): void;
  /** Receive this module's analysis frames while mounted (returns the unsubscribe). */
  subscribeAnalysis(): () => void;
  /** Latest analysis frame for `key` (seq increments per frame). */
  analysis(key: number): { data: Float32Array; seq: number } | undefined;
}

/** Props every module view receives. Views never touch the engine; they call these callbacks. */
export interface ModuleViewProps {
  module: ModuleInstance;
  desc: ModuleDescriptor;
  layout: ParamLayout;
  /** Engine bus width, so per-channel controls can show only relevant channels. */
  channels: number;
  setParam: (paramId: string, value: number) => void;
  endGesture: () => void;
  setConfig: (patch: JsonObject) => void;
  services: ModuleServices;
}

export type ModuleView = ComponentType<ModuleViewProps>;

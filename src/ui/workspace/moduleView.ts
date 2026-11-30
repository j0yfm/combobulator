import type { ComponentType } from 'react';
import type { JsonObject } from '../../types/common.ts';
import type { ModuleInstance } from '../../types/graph.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ParamLayout } from '../../types/parameters.ts';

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
}

export type ModuleView = ComponentType<ModuleViewProps>;

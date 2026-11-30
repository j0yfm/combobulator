/** View registry (main thread only). Modules without a custom view use GenericView. */
import type { ModuleView } from '../ui/workspace/moduleView.ts';
import { GenericView } from '../ui/workspace/GenericView.tsx';
import { GenView } from './generators/gen/view.tsx';
import { GainView } from './processors/gain/view.tsx';

const views: Record<string, ModuleView> = {
  gen: GenView,
  gain: GainView,
};

export function viewFor(type: string): ModuleView {
  return views[type] ?? GenericView;
}

/** Control view: the macro value first, then shaping and destinations. */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ModulatorView } from '../../../ui/modulation/ModulatorView.tsx';

export function ControlView(props: ModuleViewProps) {
  return <ModulatorView {...props} />;
}

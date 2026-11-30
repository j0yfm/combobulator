/** Agitation view: source parameters and destinations. */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ModulatorView } from '../../../ui/modulation/ModulatorView.tsx';

export function AgitationView(props: ModuleViewProps) {
  return <ModulatorView {...props} />;
}

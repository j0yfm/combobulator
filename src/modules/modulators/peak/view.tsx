/** Peak view: a Trigger button (fires every destination's envelope), parameters and destinations. */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ModulatorView } from '../../../ui/modulation/ModulatorView.tsx';

export function PeakView(props: ModuleViewProps) {
  const trigger = (
    <div className="params peak-trigger">
      <button type="button" className="trigger-btn" title="Fire the envelope on every destination" onPointerDown={() => props.services.command('trigger')}>
        ● Trigger
      </button>
    </div>
  );
  return <ModulatorView {...props} extra={trigger} />;
}

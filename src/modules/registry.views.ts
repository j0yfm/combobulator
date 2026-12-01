/** View registry (main thread only). Modules without a custom view use GenericView. */
import type { ModuleView } from '../ui/workspace/moduleView.ts';
import { GenericView } from '../ui/workspace/GenericView.tsx';
import { GenView } from './generators/gen/view.tsx';
import { GainView } from './processors/gain/view.tsx';
import { PlayView } from './generators/play/view.tsx';
import { TimeView } from './processors/time/view.tsx';
import { AgitationView } from './modulators/agitation/view.tsx';
import { ControlView } from './modulators/control/view.tsx';
import { PeakView } from './modulators/peak/view.tsx';
import { BandView } from './processors/band/view.tsx';
import { PitchView } from './processors/pitch/view.tsx';
import { CombView } from './processors/comb/view.tsx';
import { VizView } from './analysis/viz/view.tsx';
import { ChannelsView } from './processors/channels/view.tsx';

const views: Record<string, ModuleView> = {
  gen: GenView,
  gain: GainView,
  play: PlayView,
  time: TimeView,
  agitation: AgitationView,
  control: ControlView,
  peak: PeakView,
  band: BandView,
  pitch: PitchView,
  comb: CombView,
  viz: VizView,
  channels: ChannelsView,
};

export function viewFor(type: string): ModuleView {
  return views[type] ?? GenericView;
}

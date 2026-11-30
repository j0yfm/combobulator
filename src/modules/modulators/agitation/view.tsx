/**
 * Agitation view: a scope of the source's movement (white) with each
 * destination's own trajectory as a coloured trail, Restart (replays the same
 * trajectories when Seed is set), the parameters, and the destinations.
 */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ModulatorView } from '../../../ui/modulation/ModulatorView.tsx';
import { SourceScope } from '../../../ui/modulation/SourceScope.tsx';
import { useWorkspace } from '../../../ui/workspace/WorkspaceContext.tsx';

export function AgitationView(props: ModuleViewProps) {
  const ws = useWorkspace();
  const conns = ws.doc.graph.modulation.filter((c) => c.sourceId === props.module.id);
  const seed = props.module.params['seed'] ?? 1;
  const extra = (
    <div className="params scope-block">
      <SourceScope moduleId={props.module.id} conns={conns} polarity="bipolar" label={props.module.name} />
      <div className="scope-foot">
        <span className="dim small">{seed === 0 ? 'Seed 0: free (new every start)' : `Seed ${seed}: reproducible`}</span>
        <button type="button" className="toggle small" title="Restart every trajectory from its seed" onClick={() => props.services.command('restart')}>
          ↻ Restart
        </button>
      </div>
    </div>
  );
  return <ModulatorView {...props} extra={extra} />;
}

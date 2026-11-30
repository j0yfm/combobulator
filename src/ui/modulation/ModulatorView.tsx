/** Shared view for modulators: the source's parameters, then its destinations. */
import type { ReactNode } from 'react';
import type { ModuleId } from '../../types/common.ts';
import type { ModuleViewProps } from '../workspace/moduleView.ts';
import { GenericView } from '../workspace/GenericView.tsx';
import { DestinationList } from './DestinationList.tsx';

export function ModulatorView(props: ModuleViewProps & { extra?: ReactNode }) {
  return (
    <>
      {props.extra}
      <GenericView {...props} />
      <DestinationList sourceId={props.module.id as ModuleId} />
    </>
  );
}

import { useTranslation } from 'react-i18next';

import { StaticTag, type StaticTagColor } from '@/components/common/static-tag';
import type { ConnectionState } from '@/lib/api/resources/connections';

const STATE_KEYS = {
  invited: 'connections.states.invited',
  requested: 'connections.states.requested',
  responded: 'connections.states.responded',
  active: 'connections.states.active',
  completed: 'connections.states.completed',
  abandoned: 'connections.states.abandoned',
} as const satisfies Record<ConnectionState, string>;

function stateColor(state: ConnectionState): StaticTagColor {
  if (state === 'active' || state === 'completed') return 'green';
  if (state === 'abandoned') return 'grey';
  return 'yellow';
}

export function ConnectionStatus({ state }: { state?: ConnectionState }) {
  const { t } = useTranslation();
  return state ? (
    <StaticTag
      color={stateColor(state)}
      tagStyle="circular"
      label={t(STATE_KEYS[state])}
    />
  ) : (
    t('common.notAvailable')
  );
}

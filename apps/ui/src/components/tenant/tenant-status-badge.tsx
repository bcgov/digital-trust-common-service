import { TagGroup, TagList } from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/common/badge';
import type { TenantStatus } from '@/lib/api/resources/tenants';

export function TenantStatusBadge({ status }: { status: TenantStatus }) {
  const { t } = useTranslation();
  return (
    <Badge variant={status === 'active' ? 'default' : 'secondary'}>
      {t(`tenants.status.${status}`)}
    </Badge>
  );
}

/** The record-table status tag uses BCDS success and important colours. */
export function TenantStatusTag({ status }: { status: TenantStatus }) {
  const { t } = useTranslation();
  const label = t(`tenants.status.${status}`);
  const color =
    status === 'active' ? 'green' : status === 'suspended' ? 'bc-gold' : 'grey';

  return (
    <TagGroup
      aria-label={t('common.status')}
      className="bcds-react-aria-TagGroup tenant-status-tag"
    >
      <TagList
        items={[
          {
            id: status,
            textValue: label,
            size: 'small',
            tagStyle: 'circular',
            color,
          },
        ]}
      />
    </TagGroup>
  );
}

import { Button } from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { CopyIcon } from '@/components/common/icons';
import { notify } from '@/components/common/sonner';
import type { IssuanceProfile } from '@/lib/api/resources/issuance-profiles';

export function IssuanceProfileIdentifier({
  profile,
}: {
  profile: Pick<IssuanceProfile, 'name' | 'version'>;
}) {
  const { t } = useTranslation();
  const identifier =
    profile.name && profile.version
      ? `${profile.name}/${profile.version}`
      : null;

  if (!identifier) return t('issuanceProfiles.unavailable');

  return (
    <div className="flex items-center gap-1">
      <span className="min-w-0 break-words">{identifier}</span>
      <Button
        variant="tertiary"
        size="small"
        isIconButton
        aria-label={t('issuanceProfiles.copyIdentifier', { identifier })}
        onPress={() => {
          if (!navigator.clipboard) {
            notify.danger(t('issuanceProfiles.copyFailed'));
            return;
          }
          void navigator.clipboard
            .writeText(identifier)
            .then(() => notify.success(t('issuanceProfiles.copied')))
            .catch(() => notify.danger(t('issuanceProfiles.copyFailed')));
        }}
      >
        <CopyIcon className="size-4" />
      </Button>
    </div>
  );
}

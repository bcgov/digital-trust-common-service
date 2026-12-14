import { Button } from '@bcgov/design-system-react-components';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PlusIcon } from '@/components/common/icons';

import { CreateInvitationDialog } from './create-invitation-dialog';

export function CreateInvitationButton({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onPress={() => setOpen(true)}>
        <PlusIcon className="size-5" />
        {t('connections.create.title')}
      </Button>
      {open && (
        <CreateInvitationDialog
          tenantId={tenantId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

import {
  AlertDialog,
  Button,
  InlineAlert,
  Modal,
} from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { useDeleteConnection } from '@/lib/api/queries/connections';
import type { Connection } from '@/lib/api/resources/connections';

export function DeleteConnectionDialog({
  connection,
  tenantId,
  onClose,
}: {
  connection: Connection;
  tenantId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const remove = useDeleteConnection(tenantId);
  const title = t('connections.delete.title');

  return (
    <Modal
      isOpen
      isDismissable={!remove.isPending}
      isKeyboardDismissDisabled={remove.isPending}
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <AlertDialog
        variant="warning"
        data-destructive
        role="alertdialog"
        aria-label={title}
        title={title}
        buttons={[
          <Button
            key="cancel"
            variant="secondary"
            isDisabled={remove.isPending}
            onPress={onClose}
          >
            {t('common.cancel')}
          </Button>,
          <Button
            key="confirm"
            danger
            isDisabled={remove.isPending || !connection.id}
            onPress={() => {
              if (connection.id) {
                remove.mutate(connection.id, { onSuccess: onClose });
              }
            }}
          >
            {remove.isPending
              ? t('connections.delete.deleting')
              : t('common.delete')}
          </Button>,
        ]}
      >
        <p>
          {t('connections.delete.confirm', {
            name:
              connection.their_label || connection.their_did || connection.id,
          })}
        </p>
        {remove.isError && (
          <InlineAlert
            variant="danger"
            role="alert"
            description={
              remove.error instanceof Error
                ? remove.error.message
                : t('connections.delete.failed')
            }
          />
        )}
      </AlertDialog>
    </Modal>
  );
}

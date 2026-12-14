import {
  Button,
  Checkbox,
  TextField,
} from '@bcgov/design-system-react-components';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { ConnectorSelect } from '@/components/common/connector-select';
import { FormActions, FormDialog } from '@/components/common/form-dialog';
import { LoadError, LoadingMessage } from '@/components/common/query-status';
import { useCreateInvitation } from '@/lib/api/queries/connections';
import { useConnectors } from '@/lib/api/queries/connectors';
import { useAuth } from '@/lib/auth/context';
import { hasScope, TENANT_ADMIN_SCOPE } from '@/lib/auth/scopes';

import { InvitationContent } from './invitation-dialog';

export function CreateInvitationDialog({
  tenantId,
  onClose,
}: {
  tenantId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const canReadConnectors = hasScope(user, TENANT_ADMIN_SCOPE);
  const connectors = useConnectors(tenantId, { enabled: canReadConnectors });
  const activeConnectors = (connectors.data?.data ?? []).filter(
    (connector) => connector.active && connector.id,
  );
  const [connectorId, setConnectorId] = useState('default');
  const [label, setLabel] = useState('');
  const [multiUse, setMultiUse] = useState(false);
  const invitation = useCreateInvitation(tenantId);
  const url = invitation.data?.url;
  const canCreate =
    !canReadConnectors ||
    (connectors.isSuccess &&
      activeConnectors.length > 0 &&
      (connectorId === 'default' ||
        activeConnectors.some((connector) => connector.id === connectorId)));
  const close = () => {
    if (!invitation.isPending) onClose();
  };

  return (
    <FormDialog
      label={t(url ? 'connections.create.created' : 'connections.create.title')}
      intro={t(url ? 'connections.create.share' : 'connections.create.intro')}
      error={invitation.error}
      isLoading={invitation.isPending}
      loadingMessage={t('connections.create.creating')}
      onClose={close}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canCreate || invitation.isPending || url) return;
        invitation.mutate({
          connector_id: connectorId,
          ...(label.trim() || multiUse
            ? {
                metadata: {
                  ...(label.trim() ? { label: label.trim() } : {}),
                  ...(multiUse ? { multiUse: true } : {}),
                },
              }
            : {}),
        });
      }}
      actions={
        url ? (
          <Button variant="secondary" onPress={close}>
            {t('common.close')}
          </Button>
        ) : (
          <FormActions
            submitLabel={t('connections.create.title')}
            isDisabled={!canCreate}
            isPending={invitation.isPending}
            onClose={close}
          />
        )
      }
    >
      {url ? (
        <InvitationContent
          url={url}
          shortUrl={invitation.data?.shortUrl}
          expiresAt={invitation.data?.shortExpiresAt}
        />
      ) : (
        <>
          {canReadConnectors && connectors.isLoading && (
            <LoadingMessage>
              {t('connections.create.loadingConnectors')}
            </LoadingMessage>
          )}
          {canReadConnectors && connectors.isError && (
            <LoadError
              message={t('connections.create.connectorsFailed')}
              onRetry={() => void connectors.refetch()}
            />
          )}
          {canReadConnectors &&
            connectors.isSuccess &&
            activeConnectors.length === 0 && (
              <p role="status">
                {t('connections.create.noConnectors')}{' '}
                <Link
                  className="underline"
                  to={`/tenants/${tenantId}/connectors`}
                >
                  {t('connections.create.manageConnectors')}
                </Link>
              </p>
            )}
          {canReadConnectors && activeConnectors.length > 0 && (
            <ConnectorSelect
              label={t('connections.create.connector')}
              value={connectorId}
              onChange={setConnectorId}
              isDisabled={invitation.isPending}
              connectors={activeConnectors}
              defaultOptionLabel={t('connections.create.defaultConnector')}
            />
          )}
          <p className="text-small-body text-(--typography-color-secondary)">
            {t('connections.create.defaultHelp')}
          </p>
          <TextField
            label={`${t('connections.create.label')} ${t('common.optional')}`}
            description={t('connections.create.labelHelp')}
            value={label}
            onChange={setLabel}
            isDisabled={invitation.isPending}
          />
          <Checkbox
            isSelected={multiUse}
            onChange={setMultiUse}
            isDisabled={invitation.isPending}
          >
            {t('connections.create.multiUse')}
          </Checkbox>
          <p className="text-small-body text-(--typography-color-secondary)">
            {t('connections.create.multiUseHelp')}
          </p>
        </>
      )}
    </FormDialog>
  );
}

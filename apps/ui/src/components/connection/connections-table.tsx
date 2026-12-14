import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Separator,
} from '@bcgov/design-system-react-components';
import { AppWindow } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  CircleInfoIcon,
  EllipsisVerticalIcon,
  TrashIcon,
} from '@/components/common/icons';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/common/table';
import type { Connection } from '@/lib/api/resources/connections';

import { ConnectionDetailsDrawer } from './connection-details-drawer';
import { ConnectionStatus } from './connection-status';
import { DeleteConnectionDialog } from './delete-connection-dialog';
import { InvitationDialog } from './invitation-dialog';

export function ConnectionsTable({
  connections,
  tenantId,
}: {
  connections: readonly Connection[];
  tenantId: string;
}) {
  const { t, i18n } = useTranslation();
  const dateTime = new Intl.DateTimeFormat(i18n.language, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [connectionToDelete, setConnectionToDelete] =
    useState<Connection | null>(null);
  const [invitationToView, setInvitationToView] = useState<Connection | null>(
    null,
  );

  return (
    <div className="min-w-0">
      <Table
        aria-label={t('connections.title')}
        variant="record"
        className="min-w-[72rem] table-fixed"
      >
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('connections.label')}</TableHead>
            <TableHead scope="col">{t('connections.did')}</TableHead>
            <TableHead scope="col" className="w-40">
              {t('connections.state')}
            </TableHead>
            <TableHead scope="col" className="w-48">
              {t('connections.invitation')}
            </TableHead>
            <TableHead scope="col" className="w-56">
              {t('connections.lastUpdated')}
            </TableHead>
            <TableHead scope="col" className="w-20 text-right">
              <span className="sr-only">{t('common.actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {connections.map((connection) => {
            const isInvitation = Boolean(
              connection.metadata?.invitationId ||
              connection.metadata?.invitationUrl,
            );
            return (
              <TableRow
                key={connection.id}
                className="border-(--surface-color-border-default)"
              >
                <TableCell className="whitespace-normal break-words font-bold">
                  {!isInvitation &&
                    (connection.their_label || t('common.notAvailable'))}
                </TableCell>
                <TableCell className="whitespace-normal break-all font-mono text-label text-(--typography-color-secondary)">
                  {!isInvitation &&
                    (connection.their_did || t('common.notAvailable'))}
                </TableCell>
                <TableCell>
                  <ConnectionStatus state={connection.state} />
                </TableCell>
                <TableCell>
                  {isInvitation ? (
                    <Button
                      variant="secondary"
                      size="small"
                      style={{ width: '100%' }}
                      aria-haspopup="dialog"
                      onPress={() => setInvitationToView(connection)}
                    >
                      {t(
                        connection.metadata?.multiUse === true
                          ? 'connections.multiUse'
                          : 'connections.singleUse',
                      )}
                      <AppWindow
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    </Button>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-normal tabular-nums text-(--typography-color-secondary)">
                  {connection.updated_at ? (
                    <time dateTime={connection.updated_at}>
                      {dateTime.format(new Date(connection.updated_at))}
                    </time>
                  ) : (
                    t('common.notAvailable')
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <MenuTrigger>
                    <Button
                      variant="tertiary"
                      isIconButton
                      isDisabled={!connection.id}
                      aria-label={t('connections.actionsFor', {
                        name:
                          connection.their_label ||
                          connection.their_did ||
                          connection.id,
                      })}
                    >
                      <EllipsisVerticalIcon className="size-5" />
                    </Button>
                    <Menu
                      placement="bottom end"
                      className="bcds-react-aria-Menu medium record-menu"
                      onAction={(key) => {
                        if (key === 'view') {
                          setConnectionId(connection.id ?? null);
                        } else if (key === 'delete') {
                          setConnectionToDelete(connection);
                        }
                      }}
                    >
                      <MenuItem id="view" textValue={t('common.viewDetails')}>
                        <CircleInfoIcon className="size-5 shrink-0" />
                        {t('common.viewDetails')}
                      </MenuItem>
                      <Separator size="small" />
                      <MenuItem id="delete" textValue={t('common.delete')}>
                        <TrashIcon className="size-5 shrink-0 text-(--icons-color-danger)" />
                        <span className="text-(--typography-color-danger)">
                          {t('common.delete')}
                        </span>
                      </MenuItem>
                    </Menu>
                  </MenuTrigger>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {connectionId && (
        <ConnectionDetailsDrawer
          tenantId={tenantId}
          connectionId={connectionId}
          onClose={() => setConnectionId(null)}
        />
      )}
      {connectionToDelete && (
        <DeleteConnectionDialog
          connection={connectionToDelete}
          tenantId={tenantId}
          onClose={() => setConnectionToDelete(null)}
        />
      )}
      {invitationToView && (
        <InvitationDialog
          connection={invitationToView}
          onClose={() => setInvitationToView(null)}
        />
      )}
    </div>
  );
}

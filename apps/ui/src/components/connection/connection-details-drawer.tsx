import { Button } from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/common/drawer';
import { LoadError, LoadingMessage } from '@/components/common/query-status';
import { ApiError } from '@/lib/api/errors';
import { useConnection } from '@/lib/api/queries/connections';
import { useAuth } from '@/lib/auth/context';
import { hasScope } from '@/lib/auth/scopes';

import { ConnectionStatus } from './connection-status';

export function ConnectionDetailsDrawer({
  tenantId,
  connectionId,
  onClose,
}: {
  tenantId: string;
  connectionId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const canRead = hasScope(user, 'connections:manage');
  const query = useConnection(tenantId, connectionId, { enabled: canRead });
  const forbidden =
    !canRead || (query.error instanceof ApiError && query.error.status === 403);
  const notFound =
    query.error instanceof ApiError && query.error.status === 404;
  const connection = query.data;
  const dateTime = new Intl.DateTimeFormat(i18n.language, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });

  return (
    <Drawer open onOpenChange={(open) => !open && onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{t('connections.details.title')}</DrawerTitle>
        </DrawerHeader>
        <DrawerBody className="min-h-0">
          {forbidden ? (
            <p role="status">{t('connections.forbidden')}</p>
          ) : (
            <>
              {query.isLoading && (
                <LoadingMessage>
                  {t('connections.details.loading')}
                </LoadingMessage>
              )}
              {notFound && (
                <p role="status">{t('connections.details.notFound')}</p>
              )}
              {query.isError && !notFound && (
                <LoadError
                  message={t('connections.details.loadFailed')}
                  onRetry={() => void query.refetch()}
                />
              )}
              {query.isSuccess && connection && (
                <dl className="divide-y divide-(--surface-color-border-default) border-y border-(--surface-color-border-default) text-small-body [&>div]:space-y-1.5 [&>div]:py-4 [&_dd]:min-w-0 [&_dd]:break-words [&_dd]:text-(--typography-color-secondary) [&_dt]:font-bold [&_dt]:text-(--typography-color-primary)">
                  <div>
                    <dt>{t('connections.label')}</dt>
                    <dd>
                      {connection.their_label || t('common.notAvailable')}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('connections.did')}</dt>
                    <dd className="font-mono [overflow-wrap:anywhere]">
                      {connection.their_did || t('common.notAvailable')}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('connections.state')}</dt>
                    <dd>
                      <ConnectionStatus state={connection.state} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('common.created')}</dt>
                    <dd className="tabular-nums">
                      {connection.created_at ? (
                        <time dateTime={connection.created_at}>
                          {dateTime.format(new Date(connection.created_at))}
                        </time>
                      ) : (
                        t('common.notAvailable')
                      )}
                    </dd>
                  </div>
                </dl>
              )}
            </>
          )}
        </DrawerBody>
        <DrawerFooter className="shrink-0">
          <Button variant="secondary" onPress={onClose}>
            {t('common.close')}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

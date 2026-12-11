import { Button } from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { AccessDenied } from '@/components/common/access-denied';
import { EmptyState } from '@/components/common/empty';
import { ShareNodesIcon } from '@/components/common/icons';
import { PageHeader } from '@/components/common/page-header';
import { LoadError, LoadingMessage } from '@/components/common/query-status';
import { ConnectionsTable } from '@/components/connection/connections-table';
import { CreateInvitationButton } from '@/components/connection/create-invitation-button';
import { ApiError } from '@/lib/api/errors';
import { useConnectionPages } from '@/lib/api/queries/connections';
import { useAuth } from '@/lib/auth/context';
import { hasScope } from '@/lib/auth/scopes';
import { useWorkingTenant } from '@/lib/tenant/active-tenant';

export function ConnectionsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { tenant, status, refetch } = useWorkingTenant();
  const canManage = hasScope(user, 'connections:manage');
  const connectionsQuery = useConnectionPages(
    tenant?.id,
    {},
    {
      enabled: canManage,
    },
  );
  const connections =
    connectionsQuery.data?.pages
      .flatMap((page) => page.data)
      .filter((connection) => connection.protocol === 'didcomm-v1') ?? [];
  const isForbidden =
    !canManage ||
    (connectionsQuery.error instanceof ApiError &&
      connectionsQuery.error.status === 403);

  if (isForbidden) {
    return (
      <AccessDenied
        title={t('connections.title')}
        headingLevel={1}
        description={t('connections.forbidden')}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-xlarge">
      <PageHeader
        title={t('connections.title')}
        subtitle={t('connections.subtitle')}
        actions={
          tenant && (
            <CreateInvitationButton key={tenant.id} tenantId={tenant.id} />
          )
        }
      />
      {(status === 'loading' || (tenant && connectionsQuery.isLoading)) && (
        <LoadingMessage>{t('connections.loading')}</LoadingMessage>
      )}
      {status === 'error' && (
        <LoadError
          message={t('connections.membershipsLoadFailed')}
          onRetry={refetch}
        />
      )}
      {status === 'ready' && !tenant && (
        <LoadingMessage>{t('connections.noActiveTenant')}</LoadingMessage>
      )}
      {tenant && connectionsQuery.isError && (
        <LoadError
          message={
            connectionsQuery.error instanceof ApiError
              ? connectionsQuery.error.message
              : t('connections.loadFailed')
          }
          onRetry={() => {
            if (connectionsQuery.isFetchNextPageError) {
              void connectionsQuery.fetchNextPage();
            } else {
              void connectionsQuery.refetch();
            }
          }}
        />
      )}
      {tenant && connections.length > 0 && (
        <ConnectionsTable
          key={tenant.id}
          tenantId={tenant.id}
          connections={connections}
        />
      )}
      {tenant && connectionsQuery.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            isDisabled={connectionsQuery.isFetching}
            onPress={() => void connectionsQuery.fetchNextPage()}
          >
            {connectionsQuery.isFetchingNextPage
              ? t('connections.loading')
              : t('connections.loadMore')}
          </Button>
        </div>
      )}
      {tenant &&
        connectionsQuery.isSuccess &&
        !connectionsQuery.hasNextPage &&
        connections.length === 0 && (
          <EmptyState
            icon={<ShareNodesIcon />}
            title={t('connections.emptyTitle')}
            description={t('connections.emptyBody')}
          />
        )}
    </div>
  );
}

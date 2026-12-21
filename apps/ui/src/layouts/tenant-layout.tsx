import {
  AlertDialog,
  Button,
  InlineAlert,
  Link,
  Modal,
} from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';
import {
  Navigate,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
  useParams,
} from 'react-router';

import { AccessDenied } from '@/components/common/access-denied';
import { ArrowUpRightFromSquareIcon } from '@/components/common/icons';
import { TenantStatusTag } from '@/components/tenant/tenant-status-badge';
import { Skeleton } from '@/components/common/skeleton';
import { getLogViewerSignInUrl } from '@/lib/config';
import { ApiError } from '@/lib/api/errors';
import { useTenant } from '@/lib/api/queries/tenants';
import { useAuth } from '@/lib/auth/context';
import { isPlatformAdmin } from '@/lib/auth/scopes';
import { replaceTenantInPath } from '@/lib/tenant/active-tenant';
import { cn } from '@/lib/utils';

export function TenantLayout() {
  const { t } = useTranslation();
  const { tenantId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const logViewerUrl = getLogViewerSignInUrl();
  const isTenantDashboard = useMatch('/tenants/:tenantId') !== null;
  const isUsersPage = useMatch('/tenants/:tenantId/users') !== null;
  const isResourcePage = [
    'connectors',
    'credential-definitions',
    'issuance-profiles',
    'connections',
    'api-clients',
  ].some((section) =>
    location.pathname.startsWith(`/tenants/${tenantId}/${section}`),
  );
  const { user } = useAuth();

  const viewingAnotherTenant = Boolean(
    tenantId && user?.tenantId && tenantId !== user.tenantId,
  );
  const redirectTo =
    viewingAnotherTenant && tenantId && user?.tenantId && !isPlatformAdmin(user)
      ? replaceTenantInPath(location.pathname, tenantId, user.tenantId)
      : null;
  const {
    data: tenant,
    isLoading,
    error,
  } = useTenant(redirectTo ? undefined : tenantId);

  if (redirectTo) {
    return <Navigate to={redirectTo} replace />;
  }

  const isSuspended =
    tenant?.status === 'suspended' ||
    (error instanceof ApiError && error.tenantStatus === 'suspended');
  if (isSuspended) {
    const close = () => {
      void navigate('/tenants', { replace: true });
    };

    return (
      <Modal
        isOpen
        isDismissable
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <AlertDialog
          variant="warning"
          isCloseable={false}
          role="alertdialog"
          aria-label={t('tenant.suspendedTitle')}
          title={t('tenant.suspendedTitle')}
          buttons={[
            <Button key="close" onPress={close}>
              {t('common.close')}
            </Button>,
          ]}
        >
          <p>{t('tenant.suspendedBody')}</p>
        </AlertDialog>
      </Modal>
    );
  }

  if (error) {
    if (error instanceof ApiError && error.status === 403) {
      return (
        <AccessDenied
          title={t('tenant.title')}
          headingLevel={1}
          description={error.message}
        />
      );
    }

    return (
      <InlineAlert
        variant="danger"
        role="alert"
        description={
          error instanceof ApiError
            ? t('tenant.loadFailedWithReason', { reason: error.message })
            : t('tenant.loadFailed')
        }
      />
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col',
        ((!isUsersPage && !isResourcePage) ||
          (viewingAnotherTenant && isPlatformAdmin(user))) &&
          'gap-(--layout-margin-large)',
      )}
    >
      {viewingAnotherTenant && isPlatformAdmin(user) && (
        <InlineAlert
          variant="info"
          description={t('tenant.viewingAnother', {
            tenant: tenant?.name ?? tenantId,
          })}
        />
      )}
      {!isUsersPage && !isResourcePage && (
        <>
          <div className="flex items-center justify-between gap-(--layout-margin-medium)">
            <div className="flex items-center gap-(--layout-margin-medium)">
              {isLoading ? (
                <Skeleton className="h-12 w-64" />
              ) : (
                <>
                  <h1 className="text-h1 font-bold text-black">
                    {tenant?.name ?? t('tenant.title')}
                  </h1>
                  {tenant?.status && <TenantStatusTag status={tenant.status} />}
                </>
              )}
            </div>
            {isTenantDashboard &&
              !isLoading &&
              !viewingAnotherTenant &&
              logViewerUrl && (
                <div className="shrink-0">
                  <Link
                    href={logViewerUrl}
                    target="_blank"
                    iconRight={
                      <ArrowUpRightFromSquareIcon className="size-5" />
                    }
                  >
                    {t('overview.viewTenantLogs')}
                  </Link>
                </div>
              )}
          </div>
        </>
      )}

      <Outlet key={tenantId} />
    </div>
  );
}

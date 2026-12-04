import { Button, InlineAlert } from '@bcgov/design-system-react-components';
import type { ParseKeys } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { CopyIcon } from '@/components/common/icons';
import { Skeleton } from '@/components/common/skeleton';
import { notify } from '@/components/common/sonner';
import { AccessTokenButton } from '@/components/tenant/access-token-button';
import { TenantOnboardingChecklist } from '@/components/tenant/tenant-onboarding-checklist';
import { ApiError } from '@/lib/api/errors';
import type { Page } from '@/lib/api/pagination';
import { useConnections } from '@/lib/api/queries/connections';
import { useCredentialDefinitions } from '@/lib/api/queries/credential-definitions';
import { useTenant } from '@/lib/api/queries/tenants';
import { useAuth } from '@/lib/auth/context';
import {
  hasScope,
  TENANT_ADMIN_SCOPE,
  USERS_MANAGE_SCOPE,
} from '@/lib/auth/scopes';

const QUICK_ACTIONS: { label: ParseKeys; to: string; scope?: string }[] = [
  { label: 'overview.issueCredential', to: 'credentials' },
  { label: 'overview.verifyPresentation', to: 'credentials' },
  { label: 'overview.manageUsers', to: 'users', scope: USERS_MANAGE_SCOPE },
];

// Only the page heading is in the Figma "Tenant Dashboard" frame. The rest
// uses the BCDS scale the tenants page is drawn with (layout/margin/*,
// regular/body, regular/smallBody, bold/H5, surface/color/*).
const H2 = 'text-h5 font-bold text-black';

interface StatCardProps {
  title: string;
  /** Omitted while the API has no endpoint for this figure. */
  query?: {
    data?: Page<unknown>;
    isLoading: boolean;
    error: Error | null;
  };
}

function StatCard({ title, query }: StatCardProps) {
  const { t } = useTranslation();
  let value: ReactNode = '—';
  let hint: ReactNode = null;

  if (!query) {
    hint = (
      <p className="text-small-body text-(--typography-color-secondary)">
        {t('overview.comingSoon')}
      </p>
    );
  } else if (query.isLoading) {
    value = <Skeleton className="h-9 w-12" />;
  } else if (query.error instanceof ApiError && query.error.status === 403) {
    // A role without the read scope is the normal case, not a failure.
    hint = (
      <p className="text-small-body text-(--typography-color-secondary)">
        {t('overview.notForRole')}
      </p>
    );
  } else if (query.error) {
    hint = (
      <InlineAlert
        variant="danger"
        role="alert"
        description={
          query.error instanceof ApiError
            ? t('overview.loadFailedWithReason', {
                reason: query.error.message,
              })
            : t('overview.loadFailed')
        }
      />
    );
  } else if (query.data) {
    // No endpoint reports a total, so a full page is a lower bound.
    const { data, pagination } = query.data;
    value = `${data.length}${pagination.has_more ? '+' : ''}`;
  }

  return (
    <div className="flex flex-col gap-(--layout-margin-xsmall) rounded-(--layout-border-radius-large) border border-(--surface-color-border-default) bg-(--surface-color-background-white) p-(--layout-padding-medium)">
      <p className="text-small-body text-(--typography-color-secondary)">
        {title}
      </p>
      <div className="text-h1 text-black tabular-nums">{value}</div>
      {hint}
    </div>
  );
}

export function TenantOverviewPage() {
  const { t, i18n } = useTranslation();
  const { tenantId } = useParams();
  const { user } = useAuth();
  const { data: tenant, isLoading, error } = useTenant(tenantId);
  const currentTenantId = tenant?.id;
  const definitions = useCredentialDefinitions(tenantId);
  const connections = useConnections(tenantId, { state: 'active', limit: 100 });
  const quickActions = QUICK_ACTIONS.filter(
    (action) => !action.scope || hasScope(user, action.scope),
  );

  if (isLoading) {
    return <Skeleton className="h-40 w-full max-w-lg" />;
  }

  if (error) {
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
    <div className="flex flex-col gap-(--layout-margin-large)">
      {hasScope(user, TENANT_ADMIN_SCOPE) && (
        <TenantOnboardingChecklist tenantId={tenantId} />
      )}

      <div className="grid gap-(--layout-margin-medium) sm:grid-cols-2 lg:grid-cols-3">
        <StatCard title={t('overview.definitions')} query={definitions} />
        <StatCard title={t('overview.activeConnections')} query={connections} />
        <StatCard title={t('overview.recentOperations')} />
      </div>

      <section className="flex flex-col gap-(--layout-margin-small)">
        <h2 className={H2}>{t('overview.quickActions')}</h2>
        <div className="flex flex-wrap gap-(--layout-margin-small)">
          {quickActions.map(({ label, to }) => (
            <Link
              key={label}
              to={to}
              className="bcds-react-aria-Button medium secondary"
            >
              {t(label)}
            </Link>
          ))}
        </div>
      </section>

      <section className="flex max-w-lg flex-col gap-(--layout-margin-medium) rounded-(--layout-border-radius-large) border border-(--surface-color-border-default) bg-(--surface-color-background-white) p-(--layout-padding-medium)">
        <h2 className={H2}>{t('overview.details')}</h2>
        <div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-(--layout-margin-large) gap-y-(--layout-margin-small) text-small-body text-black">
            <dt className="text-(--typography-color-secondary)">
              {t('overview.tenantId')}
            </dt>
            <dd className="col-span-2 flex min-w-0 items-center gap-(--layout-margin-xsmall) lg:col-span-1">
              <span className="min-w-0 flex-1 select-all break-words font-mono">
                {currentTenantId ?? '—'}
              </span>
              {currentTenantId && (
                <span className="shrink-0" title={t('overview.copyTenantId')}>
                  <Button
                    variant="tertiary"
                    size="small"
                    isIconButton
                    aria-label={t('overview.copyTenantId')}
                    onPress={() => {
                      if (!navigator.clipboard) {
                        notify.danger(t('overview.tenantIdCopyFailed'));
                        return;
                      }
                      void navigator.clipboard
                        .writeText(currentTenantId)
                        .then(() =>
                          notify.success(t('overview.tenantIdCopied')),
                        )
                        .catch(() =>
                          notify.danger(t('overview.tenantIdCopyFailed')),
                        );
                    }}
                  >
                    <CopyIcon className="size-4" />
                  </Button>
                </span>
              )}
            </dd>
            <dt className="text-(--typography-color-secondary)">
              {t('tenants.fields.slug')}
            </dt>
            <dd className="font-mono">{tenant?.slug ?? '—'}</dd>
            <dt className="text-(--typography-color-secondary)">
              {t('common.status')}
            </dt>
            <dd>
              {tenant?.status ? t(`tenants.status.${tenant.status}`) : '—'}
            </dd>
            <dt className="text-(--typography-color-secondary)">
              {t('tenants.fields.description')}
            </dt>
            <dd>{tenant?.description ?? '—'}</dd>
            <dt className="text-(--typography-color-secondary)">
              {t('common.created')}
            </dt>
            <dd>
              {tenant?.created_at
                ? new Intl.DateTimeFormat(i18n.language, {
                    year: 'numeric',
                    month: 'numeric',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: 'numeric',
                    second: 'numeric',
                  }).format(new Date(tenant.created_at))
                : '—'}
            </dd>
          </dl>
        </div>
        {currentTenantId && (
          <div className="flex justify-center">
            <AccessTokenButton
              key={`${user?.sub ?? ''}:${user?.tenantId ?? ''}`}
              tenantId={currentTenantId}
            />
          </div>
        )}
      </section>
    </div>
  );
}

import {
  Button,
  Dialog,
  InlineAlert,
  Modal,
} from '@bcgov/design-system-react-components';
import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CopyIcon } from '@/components/common/icons';
import { notify } from '@/components/common/sonner';
import { useAuth } from '@/lib/auth/context';
import { decodeJwtPayload } from '@/lib/auth/jwt';

function AccessTokenDialog({
  token: initialToken,
  tokenTenantId,
  tenantId,
  onClose,
}: {
  token: string;
  tokenTenantId: string | undefined;
  tenantId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { refreshAccessToken } = useAuth();
  const [token, setToken] = useState(initialToken);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const { exp, tenant_id: tokenTenant } = decodeJwtPayload(token);
  const activeTokenTenant =
    typeof tokenTenant === 'string' ? tokenTenant : tokenTenantId;
  const expiry =
    typeof exp === 'number' && Number.isFinite(exp)
      ? new Date(exp * 1000)
      : null;
  const validExpiry =
    expiry && Number.isFinite(expiry.getTime()) ? expiry : null;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && onClose()}>
      <Dialog aria-label={t('overview.token.title')}>
        <div className="flex flex-col gap-4 p-6">
          <h2 className="text-h5 font-bold">{t('overview.token.title')}</h2>
          <p>{t('overview.token.keepSecret')}</p>
          {activeTokenTenant && activeTokenTenant !== tenantId && (
            <InlineAlert
              variant="info"
              description={t('overview.token.otherTenant', {
                tenantId: activeTokenTenant,
              })}
            />
          )}
          <p>
            {validExpiry
              ? t('overview.token.expiresAt', {
                  date: new Intl.DateTimeFormat(i18n.language, {
                    dateStyle: 'medium',
                    timeStyle: 'long',
                  }).format(validExpiry),
                })
              : t('overview.token.expiryUnknown')}
          </p>
          {validExpiry && validExpiry.getTime() <= now && (
            <InlineAlert
              variant="warning"
              description={t('overview.token.expired')}
            />
          )}
          {refreshFailed && (
            <InlineAlert
              variant="danger"
              role="alert"
              description={t('overview.token.refreshFailed')}
            />
          )}
          <div className="select-all break-all rounded-md border border-(--surface-color-border-default) p-3 font-mono text-small-body">
            {token}
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="secondary"
              isDisabled={isRefreshing}
              onPress={() => {
                setIsRefreshing(true);
                setRefreshFailed(false);
                void refreshAccessToken()
                  .then((refreshed) => {
                    if (refreshed) {
                      setToken(refreshed);
                    } else {
                      setRefreshFailed(true);
                    }
                  })
                  .catch(() => setRefreshFailed(true))
                  .finally(() => setIsRefreshing(false));
              }}
            >
              {isRefreshing
                ? t('overview.token.refreshing')
                : t('overview.token.refresh')}
            </Button>
            <Button
              variant="secondary"
              onPress={() => {
                if (!navigator.clipboard) {
                  notify.danger(t('overview.token.copyFailed'));
                  return;
                }
                void navigator.clipboard
                  .writeText(token)
                  .then(() => notify.success(t('overview.token.copied')))
                  .catch(() => notify.danger(t('overview.token.copyFailed')));
              }}
            >
              <CopyIcon className="size-4" />
              {t('overview.token.copy')}
            </Button>
            <Button onPress={onClose}>{t('common.close')}</Button>
          </div>
        </div>
      </Dialog>
    </Modal>
  );
}

export function AccessTokenButton({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation();
  const { getAccessToken, user } = useAuth();
  const [snapshot, setSnapshot] = useState<{
    token: string;
    tenantId: string | undefined;
  } | null>(null);

  return (
    <>
      <Button
        variant="primary"
        size="small"
        onPress={() => {
          const token = getAccessToken();
          if (!token) {
            notify.danger(t('overview.token.unavailable'));
            return;
          }
          setSnapshot({ token, tenantId: user?.tenantId });
        }}
      >
        <KeyRound aria-hidden="true" className="size-4" />
        {t('overview.token.get')}
      </Button>
      {snapshot && (
        <AccessTokenDialog
          token={snapshot.token}
          tokenTenantId={snapshot.tenantId}
          tenantId={tenantId}
          onClose={() => setSnapshot(null)}
        />
      )}
    </>
  );
}

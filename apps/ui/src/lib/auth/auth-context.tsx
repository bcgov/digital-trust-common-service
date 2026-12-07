import { Button } from '@bcgov/design-system-react-components';
import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import {
  FullPageError,
  FullPageStatus,
} from '@/components/common/full-page-status';
import { setAuthHandlers } from '@/lib/api/client';
import { getAppConfig } from '@/lib/config';
import { env } from '@/lib/env';

import { AuthContext, type AuthContextValue } from './context';
import { createMockAuthClient } from './mock-auth';
import type { AuthClient } from './types';

// oidc-auth (and with it oidc-client-ts) is imported on demand so mock mode —
// the default — never ships the OIDC library in the entry chunk.
export function AuthProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [client, setClient] = useState<AuthClient | null>(() =>
    env.VITE_AUTH_MODE === 'oidc' ? null : createMockAuthClient(),
  );
  const [chunkFailed, setChunkFailed] = useState(false);

  useEffect(() => {
    if (client) return;
    let cancelled = false;
    void import('./oidc-auth')
      .then(({ createOidcAuthClient }) => {
        if (!cancelled) setClient(createOidcAuthClient(getAppConfig()));
      })
      .catch(() => {
        // Without this the app sits on "Checking your session…" forever. The
        // realistic cause is a cached index.html pointing at a hashed chunk a
        // deploy has since replaced, which a reload fixes.
        if (!cancelled) setChunkFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  if (chunkFailed) {
    return (
      <FullPageError message={t('auth.chunkFailed')}>
        <Button variant="secondary" onPress={() => window.location.reload()}>
          {t('common.reload')}
        </Button>
      </FullPageError>
    );
  }

  // Only reachable in oidc mode, for the one tick it takes to load the chunk.
  if (!client) return <FullPageStatus message={t('auth.checkingSession')} />;

  return <AuthProviderInner client={client}>{children}</AuthProviderInner>;
}

function AuthProviderInner({
  client,
  children,
}: {
  client: AuthClient;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState(),
  );

  // Hand the api client its auth seam (token attach + 401 refresh).
  useEffect(() => {
    setAuthHandlers({
      getAccessToken: () => client.getAccessToken(),
      refresh: () => client.refresh(),
      // A renew that cannot succeed means this tab's tokens are dead, not
      // that the user signed out: after a tenant switch in another tab, the
      // provider session is alive and bound to the new tenant. Clear this
      // tab only; RequireAuth sends it to sign-in, which completes silently
      // against that session. A full logout here would end it for every tab.
      onAuthFailure: () => {
        void client.clearSession();
      },
    });
    return () => setAuthHandlers(null);
  }, [client]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: state.user,
      status: state.status,
      isAuthenticated: state.status === 'authenticated',
      isLoading: state.status === 'loading',
      getAccessToken: () => client.getAccessToken(),
      refreshAccessToken: () => client.refresh(),
      login: (returnTo?: string) => client.login(returnTo),
      logout: () => client.logout(),
      completeLogin: () => client.completeLogin(),
      listAuthTenants: () => client.listAuthTenants(),
      switchTenant: (tenantId: string) => client.switchTenant(tenantId),
    }),
    [client, state],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

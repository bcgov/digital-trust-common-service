import {
  Button,
  InlineAlert,
  TextField,
} from '@bcgov/design-system-react-components';
import { toDataURL } from 'qrcode';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FormDialog } from '@/components/common/form-dialog';
import { CopyIcon } from '@/components/common/icons';
import { LoadingMessage } from '@/components/common/query-status';
import { notify } from '@/components/common/sonner';
import type { Connection } from '@/lib/api/resources/connections';

function InvitationQrCode({ url }: { url: string }) {
  const { t } = useTranslation();
  const [image, setImage] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void toDataURL(url, { width: 256, margin: 4, errorCorrectionLevel: 'L' })
      .then((dataUrl) => {
        if (active) setImage(dataUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [url]);

  if (failed) {
    return (
      <InlineAlert
        variant="danger"
        role="alert"
        description={t('connections.create.qrFailed')}
      />
    );
  }
  return image ? (
    <img
      src={image}
      alt={t('connections.create.qrAlt')}
      width={256}
      height={256}
      className="mx-auto max-w-full"
    />
  ) : (
    <LoadingMessage>{t('connections.create.qrLoading')}</LoadingMessage>
  );
}

export function InvitationContent({
  url,
  shortUrl,
  expiresAt,
}: {
  url: string;
  shortUrl?: string;
  expiresAt?: string;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  const expiry = expiresAt ? Date.parse(expiresAt) : NaN;
  const short = Boolean(shortUrl?.trim()) && expiry > now;
  const displayUrl = short && shortUrl ? shortUrl : url;

  useEffect(() => {
    if (!short) return;
    const delay = Math.min(Math.max(expiry - Date.now(), 0), 2_147_483_647);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [expiry, short, now]);

  return (
    <>
      <InvitationQrCode key={displayUrl} url={displayUrl} />
      <TextField
        label={t('connections.create.url')}
        value={displayUrl}
        isReadOnly
      />
      {short && (
        <p className="text-small-body">
          {t('connections.create.shortUrlExpiry')}
        </p>
      )}
      {shortUrl && Number.isFinite(expiry) && expiry <= now && (
        <p className="text-small-body">
          {t('connections.create.shortUrlExpired')}
        </p>
      )}
      <div className="flex justify-center">
        <Button
          variant="secondary"
          onPress={() => {
            if (!navigator.clipboard) {
              notify.danger(t('connections.create.copyFailed'));
              return;
            }
            void navigator.clipboard
              .writeText(displayUrl)
              .then(() => notify.success(t('connections.create.copied')))
              .catch(() => notify.danger(t('connections.create.copyFailed')));
          }}
        >
          <CopyIcon className="size-4" />
          {t('connections.create.copy')}
        </Button>
      </div>
    </>
  );
}

export function InvitationDialog({
  connection,
  onClose,
}: {
  connection: Connection;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const url = connection.metadata?.invitationUrl;
  const shortUrl = connection.metadata?.shortInvitationUrl;
  const expiresAt = connection.metadata?.shortInvitationExpiresAt;

  return (
    <FormDialog
      label={t('connections.invitation')}
      onClose={onClose}
      onSubmit={(event) => event.preventDefault()}
      actions={
        <Button variant="secondary" onPress={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {typeof url === 'string' && url.trim() ? (
        <InvitationContent
          url={url}
          shortUrl={typeof shortUrl === 'string' ? shortUrl : undefined}
          expiresAt={typeof expiresAt === 'string' ? expiresAt : undefined}
        />
      ) : (
        <InlineAlert
          variant="warning"
          role="alert"
          description={t('connections.invitationUrlUnavailable')}
        />
      )}
    </FormDialog>
  );
}

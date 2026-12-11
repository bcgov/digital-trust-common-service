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

export function InvitationContent({ url }: { url: string }) {
  const { t } = useTranslation();
  return (
    <>
      <InvitationQrCode key={url} url={url} />
      <TextField label={t('connections.create.url')} value={url} isReadOnly />
      <div className="flex justify-center">
        <Button
          variant="secondary"
          onPress={() => {
            if (!navigator.clipboard) {
              notify.danger(t('connections.create.copyFailed'));
              return;
            }
            void navigator.clipboard
              .writeText(url)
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
        <InvitationContent url={url} />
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

import {
  Heading,
  TextArea,
  TextField,
} from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { ConnectorSelect } from '@/components/common/connector-select';
import type { Connector } from '@/lib/api/resources/connectors';

export function DetailsStep({
  name,
  nameInvalid,
  onNameChange,
  version,
  versionInvalid,
  onVersionChange,
  description,
  onDescriptionChange,
  connectors,
  connectorId,
  connectorInvalid,
  defaultConnectorId,
  onConnectorChange,
}: {
  name: string;
  nameInvalid: boolean;
  onNameChange: (value: string) => void;
  version: string;
  versionInvalid: boolean;
  onVersionChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  connectors: readonly Connector[];
  connectorId: string;
  connectorInvalid: boolean;
  defaultConnectorId: string | undefined;
  onConnectorChange: (value: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-(--layout-margin-xlarge)">
      <div className="flex flex-col">
        <Heading
          level={2}
          className="mb-(--layout-margin-xsmall) text-h3 font-bold"
        >
          {t('credentialDefinitions.setup.identity')}
        </Heading>
        <p className="max-w-150 text-body text-(--typography-color-secondary)">
          {t('credentialDefinitions.setup.subtitle')}
        </p>
      </div>

      <div className="flex flex-col gap-(--layout-margin-medium)">
        <div className="flex gap-4">
          <TextField
            className="bcds-react-aria-TextField flex-1"
            label={t('credentialDefinitions.setup.name')}
            name="name"
            description={t('credentialDefinitions.setup.nameDescription')}
            isRequired
            isInvalid={nameInvalid}
            errorMessage={
              nameInvalid
                ? t('credentialDefinitions.setup.nameRequired')
                : undefined
            }
            value={name}
            onChange={onNameChange}
          />
          <TextField
            className="bcds-react-aria-TextField min-w-[400px]"
            label={t('credentialDefinitions.setup.version')}
            name="version"
            description={t('credentialDefinitions.setup.versionPlaceholder')}
            isRequired
            isInvalid={versionInvalid}
            errorMessage={
              versionInvalid
                ? t('credentialDefinitions.setup.versionInvalid')
                : undefined
            }
            value={version}
            onChange={onVersionChange}
          />
        </div>
        <TextArea
          label={t('credentialDefinitions.setup.description')}
          name="description"
          value={description}
          onChange={onDescriptionChange}
        />
      </div>
      <fieldset className="flex flex-col gap-(--layout-margin-large)">
        <legend className="mb-(--layout-margin-small) [font:var(--typography-bold-large-body)]">
          {t('credentialDefinitions.setup.format')}
        </legend>
        <div className="flex flex-col gap-(--layout-margin-large)">
          <p className="max-w-150 text-small-body text-(--typography-color-secondary)">
            {t('credentialDefinitions.setup.connectorDescription')}
          </p>
          <ConnectorSelect
            label={t('credentialDefinitions.setup.chooseConnector')}
            connectors={connectors}
            value={connectorId}
            defaultConnectorId={defaultConnectorId}
            isInvalid={connectorInvalid}
            errorMessage={
              connectorInvalid
                ? t('credentialDefinitions.setup.connectorRequired')
                : undefined
            }
            onChange={onConnectorChange}
          />
        </div>
        <div className="flex w-1/2 items-start justify-between gap-3 rounded-(--layout-border-radius-medium) border border-(--surface-color-border-default) bg-(--surface-color-background-white) p-4 has-[:checked]:border-(--surface-color-border-primary) has-[:checked]:bg-(--surface-color-background-light-blue)">
          <div className="flex flex-col">
            <label
              htmlFor="format-anoncreds"
              className="[font:var(--typography-bold-large-body)]"
            >
              {t('credentialDefinitions.setup.anoncreds')}
            </label>
            <p
              id="format-anoncreds-description"
              className="mb-(--layout-margin-xxsmall) text-body text-(--typography-color-secondary)"
            >
              {t('credentialDefinitions.setup.anoncredsDescription')}
            </p>
          </div>
          <input
            id="format-anoncreds"
            type="radio"
            name="format"
            value="anoncreds"
            checked
            readOnly
            aria-describedby="format-anoncreds-description"
            className="mt-1 size-5 shrink-0 accent-(--surface-color-primary-default)"
          />
        </div>
      </fieldset>
    </div>
  );
}

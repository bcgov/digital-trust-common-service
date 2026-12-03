import { TextArea, TextField } from '@bcgov/design-system-react-components';
import { ChevronDown } from 'lucide-react';
import {
  Button,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
  Text,
} from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { CheckIcon } from '@/components/common/icons';
import { StaticTag } from '@/components/common/static-tag';
import type { Connector } from '@/lib/api/resources/connectors';

export function DetailsStep({
  name,
  onNameChange,
  version,
  versionInvalid,
  onVersionChange,
  description,
  onDescriptionChange,
  connectors,
  connectorId,
  defaultConnectorId,
  onConnectorChange,
}: {
  name: string;
  onNameChange: (value: string) => void;
  version: string;
  versionInvalid: boolean;
  onVersionChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  connectors: readonly Connector[];
  connectorId: string;
  defaultConnectorId: string | undefined;
  onConnectorChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const selectedConnector = connectors.find(
    (connector) => connector.id === connectorId,
  );
  const connectorLabel = (connector: Connector) => {
    const type = connector.connector_type ?? '';
    return t('credentialDefinitions.setup.connectorLabel', {
      name: connector.name ?? t('connectors.unnamed'),
      type: type.charAt(0).toUpperCase() + type.slice(1),
    });
  };
  const connectorDisplay = (connector: Connector) => {
    const type = connector.connector_type ?? '';
    return (
      <Trans
        i18nKey="credentialDefinitions.setup.connectorDisplay"
        values={{
          name: connector.name ?? t('connectors.unnamed'),
          type: type.charAt(0).toUpperCase() + type.slice(1),
        }}
        components={{ name: <span className="font-bold capitalize" /> }}
      />
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <div className="mb-4 flex flex-col gap-2">
          <h2 className="text-h3 font-bold">
            {t('credentialDefinitions.setup.identity')}
          </h2>
          <p className="max-w-150 text-body text-(--typography-color-secondary)">
            {t('credentialDefinitions.setup.subtitle')}
          </p>
        </div>
        <h3 className="text-body font-bold">
          {t('credentialDefinitions.setup.credentialIdentity')}
        </h3>
        <div className="flex gap-4">
          <TextField
            className="min-w-0 flex-1"
            label={t('credentialDefinitions.setup.name')}
            name="name"
            isRequired
            value={name}
            onChange={onNameChange}
            // Untyped in BCDS 0.8.1's TextFieldProps, but forwarded by
            // react-aria's useTextField to the input at runtime.
            {...{
              placeholder: t('credentialDefinitions.setup.namePlaceholder'),
            }}
          />
          <TextField
            className="w-1/6 min-w-24"
            label={t('credentialDefinitions.setup.version')}
            name="version"
            isRequired
            isInvalid={versionInvalid}
            errorMessage={t('credentialDefinitions.setup.versionInvalid')}
            value={version}
            onChange={onVersionChange}
            {...{
              placeholder: t('credentialDefinitions.setup.versionPlaceholder'),
            }}
          />
        </div>
        <TextArea
          label={t('credentialDefinitions.setup.description')}
          name="description"
          value={description}
          onChange={onDescriptionChange}
          {...{
            placeholder: t(
              'credentialDefinitions.setup.descriptionPlaceholder',
            ),
          }}
        />
      </section>
      <section className="flex flex-col gap-4">
        <h3 className="text-body font-bold">
          {t('credentialDefinitions.setup.chooseConnector')}
        </h3>
        <div className="flex flex-col gap-2">
          <p className="max-w-150 text-body text-(--typography-color-secondary)">
            {t('credentialDefinitions.setup.connectorDescription')}
          </p>
          <Select
            aria-label={t('credentialDefinitions.setup.connector')}
            className="bcds-react-aria-Select medium wrap"
            selectedKey={connectorId || null}
            onSelectionChange={(key) => {
              if (typeof key === 'string') onConnectorChange(key);
            }}
          >
            <Button className="bcds-react-aria-Select--Button medium">
              <SelectValue className="bcds-react-aria-SelectValue">
                {selectedConnector ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="bcds-react-aria-SelectValue--Text">
                      {connectorDisplay(selectedConnector)}
                    </span>
                    {selectedConnector.id === defaultConnectorId && (
                      <StaticTag color="blue" label={t('common.default')} />
                    )}
                  </span>
                ) : (
                  <span className="bcds-react-aria-SelectValue--Text">
                    {t('credentialDefinitions.setup.noActiveConnectors')}
                  </span>
                )}
              </SelectValue>
              <ChevronDown aria-hidden="true" className="size-5 shrink-0" />
            </Button>
            <Popover className="bcds-react-aria-Select--Popover" offset={4}>
              <ListBox className="bcds-react-aria-Select--ListBox medium">
                {connectors.map((connector) => (
                  <ListBoxItem
                    key={connector.id}
                    id={connector.id}
                    textValue={connectorLabel(connector)}
                    className="bcds-react-aria-Select--ListBoxItem"
                  >
                    {({ isSelected }) => (
                      <>
                        <div className="bcds-react-aria-Select--ListBoxItem-Text-container">
                          <Text
                            slot="label"
                            className="bcds-react-aria-Select--ListBoxItem-Text-label flex items-center gap-2"
                          >
                            <span>{connectorDisplay(connector)}</span>
                            {connector.id === defaultConnectorId && (
                              <StaticTag
                                color="blue"
                                label={t('common.default')}
                              />
                            )}
                          </Text>
                          {connector.endpoint_url && (
                            <Text
                              slot="description"
                              className="bcds-react-aria-Select--ListBoxItem-Text-description"
                            >
                              {connector.endpoint_url}
                            </Text>
                          )}
                        </div>
                        {isSelected && (
                          <CheckIcon className="size-4 shrink-0" />
                        )}
                      </>
                    )}
                  </ListBoxItem>
                ))}
              </ListBox>
            </Popover>
          </Select>
        </div>
      </section>
      <section className="flex flex-col gap-4">
        <h3 className="text-body font-bold">
          {t('credentialDefinitions.setup.format')}
        </h3>
        <div className="flex w-1/2 items-start justify-between gap-3 rounded-(--layout-border-radius-medium) border border-(--surface-color-border-default) bg-(--surface-color-background-white) p-4 has-[:checked]:border-(--surface-color-border-active) has-[:checked]:bg-(--surface-color-background-light-blue)">
          <div className="flex flex-col gap-1">
            <label htmlFor="format-anoncreds" className="text-body font-bold">
              {t('credentialDefinitions.setup.anoncreds')}
            </label>
            <p
              id="format-anoncreds-description"
              className="text-small-body text-(--typography-color-secondary)"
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
      </section>
    </div>
  );
}

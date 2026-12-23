import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  Label,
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

export function ConnectorSelect({
  connectors,
  value,
  onChange,
  label,
  hideLabel = false,
  defaultConnectorId,
  defaultOptionLabel,
  isDisabled = false,
  isInvalid = false,
  errorMessage,
}: {
  connectors: readonly Connector[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  hideLabel?: boolean;
  defaultConnectorId?: string;
  defaultOptionLabel?: string;
  isDisabled?: boolean;
  isInvalid?: boolean;
  errorMessage?: string;
}) {
  const { t } = useTranslation();
  // Keep the popup within enclosing dialogs so their focus traps include it.
  const [popoverContainer, setPopoverContainer] =
    useState<HTMLDivElement | null>(null);
  const selectedConnector = connectors.find(
    (connector) => connector.id === value,
  );
  const connectorLabel = (connector: Connector) => {
    const type = connector.connector_type ?? '';
    return t('connectors.select.optionLabel', {
      name: connector.name ?? t('connectors.unnamed'),
      type: type.charAt(0).toUpperCase() + type.slice(1),
    });
  };
  const connectorDisplay = (connector: Connector) => {
    const type = connector.connector_type ?? '';
    return (
      <Trans
        i18nKey="connectors.select.optionDisplay"
        values={{
          name: connector.name ?? t('connectors.unnamed'),
          type: type.charAt(0).toUpperCase() + type.slice(1),
        }}
        components={{ name: <span className="font-bold capitalize" /> }}
      />
    );
  };

  return (
    <div ref={setPopoverContainer}>
      <Select
        className="bcds-react-aria-Select medium wrap"
        selectedKey={value || null}
        onSelectionChange={(key) => {
          if (typeof key === 'string') onChange(key);
        }}
        isDisabled={isDisabled}
        isInvalid={isInvalid}
      >
        <Label
          className={hideLabel ? 'sr-only' : 'bcds-react-aria-Select--Label'}
        >
          {label}
        </Label>
        <Button className="bcds-react-aria-Select--Button medium">
          <SelectValue className="bcds-react-aria-SelectValue">
            {defaultOptionLabel && value === 'default' ? (
              <span className="bcds-react-aria-SelectValue--Text font-bold">
                {defaultOptionLabel}
              </span>
            ) : selectedConnector ? (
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
                {t('connectors.select.empty')}
              </span>
            )}
          </SelectValue>
          <ChevronDown aria-hidden="true" className="size-5 shrink-0" />
        </Button>
        <Popover
          className="bcds-react-aria-Select--Popover"
          offset={4}
          UNSTABLE_portalContainer={popoverContainer ?? undefined}
        >
          <ListBox className="bcds-react-aria-Select--ListBox medium">
            {defaultOptionLabel && (
              <ListBoxItem
                id="default"
                textValue={defaultOptionLabel}
                className="bcds-react-aria-Select--ListBoxItem"
              >
                {({ isSelected }) => (
                  <>
                    <Text
                      slot="label"
                      className="bcds-react-aria-Select--ListBoxItem-Text-label font-bold"
                    >
                      {defaultOptionLabel}
                    </Text>
                    {isSelected && <CheckIcon className="size-4 shrink-0" />}
                  </>
                )}
              </ListBoxItem>
            )}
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
                          <StaticTag color="blue" label={t('common.default')} />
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
                    {isSelected && <CheckIcon className="size-4 shrink-0" />}
                  </>
                )}
              </ListBoxItem>
            ))}
          </ListBox>
        </Popover>
        {errorMessage && (
          <Text
            slot="errorMessage"
            className="text-small-body text-(--typography-color-danger)"
          >
            {errorMessage}
          </Text>
        )}
      </Select>
    </div>
  );
}

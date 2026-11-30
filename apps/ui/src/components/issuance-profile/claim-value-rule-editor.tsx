import {
  Button,
  Checkbox,
  Select,
  TextField,
} from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { PlusIcon, TrashIcon } from '@/components/common/icons';

import {
  validateValueRule,
  type ClaimValueRule,
  type ClaimValueType,
} from './claim-value-rules';

function BooleanValueSelect({
  label,
  showLabel,
  value,
  isDisabled,
  className,
  onChange,
}: {
  label: string;
  showLabel?: boolean;
  value: string;
  isDisabled: boolean;
  className?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <Select
      className={className}
      aria-label={label}
      label={showLabel ? label : undefined}
      placeholder={t('common.select')}
      selectedKey={value === 'true' || value === 'false' ? value : null}
      items={(['true', 'false'] as const).map((option) => ({
        id: option,
        label: t(`issuanceProfiles.valueRules.booleanValues.${option}`),
      }))}
      isDisabled={isDisabled}
      isInvalid={
        !validateValueRule({ mode: 'const', values: [value] }, 'boolean').valid
      }
      errorMessage={t('issuanceProfiles.valueRules.booleanInvalid')}
      onSelectionChange={(option) => {
        if (option === 'true' || option === 'false') onChange(option);
      }}
    />
  );
}

export function ClaimValueRuleEditor({
  name,
  type,
  rule,
  isDisabled,
  isRequiredByDefinition,
  onChange,
}: {
  name: string;
  type: ClaimValueType;
  rule: ClaimValueRule | undefined;
  isDisabled: boolean;
  isRequiredByDefinition: boolean;
  onChange: (rule: ClaimValueRule | undefined) => void;
}) {
  const { t } = useTranslation();
  const validation = rule && validateValueRule(rule, type);

  return (
    <div className="flex flex-col gap-3 rounded-(--layout-border-radius-medium) border border-(--surface-color-border-default) bg-(--surface-color-background-light-blue) p-4">
      <h3 className="text-h5 font-bold break-words">{name}</h3>
      <Checkbox
        value={name}
        aria-label={t('issuanceProfiles.valueRules.requiredFor', { name })}
        isDisabled={isDisabled || isRequiredByDefinition}
      >
        {t('issuanceProfiles.valueRules.required')}
      </Checkbox>
      <Select
        aria-label={t('issuanceProfiles.valueRules.ruleFor', { name })}
        isDisabled={isDisabled}
        value={rule?.mode ?? 'any'}
        items={(['any', 'enum', 'const'] as const).map((mode) => ({
          id: mode,
          label: t(`issuanceProfiles.valueRules.modes.${mode}`),
        }))}
        onChange={(mode) => {
          if (mode === 'any') onChange(undefined);
          else if (mode === 'enum' || mode === 'const') {
            if (mode === rule?.mode) return;
            onChange({
              mode,
              values: [
                (mode === 'const' ? rule?.constValue : undefined) ??
                  rule?.values[0] ??
                  '',
              ],
            });
          }
        }}
      />
      {rule && (
        <>
          <p className="text-small-body text-(--typography-color-secondary)">
            {t(`issuanceProfiles.valueRules.hints.${type}`)}
          </p>
          {rule.values.map((value, index) => {
            const valueValidation = validateValueRule(
              { mode: 'const', values: [value] },
              type,
            );
            const valueLabel = t('issuanceProfiles.valueRules.valueFor', {
              name,
              index: index + 1,
            });
            const updateValue = (next: string) =>
              onChange({
                ...rule,
                values: rule.values.map((item, itemIndex) =>
                  itemIndex === index ? next : item,
                ),
              });
            return (
              <div key={index} className="flex items-end gap-3">
                {type === 'boolean' ? (
                  <BooleanValueSelect
                    className="min-w-0 flex-1"
                    label={valueLabel}
                    value={value}
                    isDisabled={isDisabled}
                    onChange={updateValue}
                  />
                ) : (
                  <TextField
                    className="min-w-0 flex-1"
                    aria-label={valueLabel}
                    value={value}
                    isDisabled={isDisabled}
                    isInvalid={!valueValidation.valid}
                    errorMessage={t('issuanceProfiles.valueRules.invalid')}
                    onChange={updateValue}
                  />
                )}
                {rule.mode === 'enum' && (
                  <Button
                    type="button"
                    variant="tertiary"
                    isIconButton
                    isDisabled={isDisabled}
                    aria-label={t('issuanceProfiles.valueRules.remove', {
                      name,
                      index: index + 1,
                    })}
                    onPress={() =>
                      onChange({
                        ...rule,
                        values: rule.values.filter(
                          (_, itemIndex) => itemIndex !== index,
                        ),
                      })
                    }
                  >
                    <TrashIcon className="size-5" />
                  </Button>
                )}
              </div>
            );
          })}
          {rule.mode === 'enum' && (
            <div>
              <Button
                type="button"
                variant="primary"
                isDisabled={
                  isDisabled || (type === 'boolean' && rule.values.length >= 2)
                }
                onPress={() =>
                  onChange({ ...rule, values: [...rule.values, ''] })
                }
              >
                <PlusIcon className="size-5" />
                {t('issuanceProfiles.valueRules.add')}
              </Button>
            </div>
          )}
          {rule.mode === 'enum' &&
            rule.constValue !== undefined &&
            (type === 'boolean' ? (
              <BooleanValueSelect
                label={t('issuanceProfiles.valueRules.fixedValueFor', { name })}
                showLabel
                value={rule.constValue}
                isDisabled={isDisabled}
                onChange={(constValue) => onChange({ ...rule, constValue })}
              />
            ) : (
              <TextField
                label={t('issuanceProfiles.valueRules.fixedValueFor', { name })}
                value={rule.constValue}
                isDisabled={isDisabled}
                isInvalid={
                  !validateValueRule(
                    { mode: 'const', values: [rule.constValue] },
                    type,
                  ).valid
                }
                errorMessage={t('issuanceProfiles.valueRules.invalid')}
                onChange={(constValue) => onChange({ ...rule, constValue })}
              />
            ))}
          {validation &&
            !validation.valid &&
            validation.reason !== 'invalid' && (
              <p
                role="alert"
                className="text-small-body text-(--typography-color-danger)"
              >
                {t(
                  validation.reason === 'empty'
                    ? 'issuanceProfiles.valueRules.empty'
                    : validation.reason === 'conflict'
                      ? 'issuanceProfiles.valueRules.conflict'
                      : 'issuanceProfiles.valueRules.duplicate',
                )}
              </p>
            )}
        </>
      )}
    </div>
  );
}

import {
  Button,
  Heading,
  Select,
  TextField,
} from '@bcgov/design-system-react-components';
import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GripVerticalIcon,
  PlusIcon,
  TrashIcon,
} from '@/components/common/icons';
import { cn } from '@/lib/utils';

export interface Attribute {
  id: string;
  name: string;
  type: 'string' | 'integer' | 'number' | 'boolean';
}

function move<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length || from === to) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

interface AttributesStepProps {
  attributes: Attribute[];
  duplicateNames: ReadonlySet<string>;
  duplicateWarningId: string;
  onChange: (attributes: Attribute[]) => void;
}

export function AttributesStep({
  attributes,
  duplicateNames,
  duplicateWarningId,
  onChange: setAttributes,
}: AttributesStepProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const [nextId, setNextId] = useState(1);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const addAttribute = () => {
    setAttributes([
      ...attributes,
      { id: `${idPrefix}-${nextId}`, name: '', type: 'string' },
    ]);
    setNextId(nextId + 1);
  };

  const endDrag = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  const handleKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const target = event.key === 'ArrowUp' ? index - 1 : index + 1;
    setAttributes(move(attributes, index, target));
  };

  return (
    <div className="flex flex-col gap-(--layout-margin-xlarge)">
      <div className="flex flex-col">
        <Heading
          level={2}
          className="mb-(--layout-margin-xsmall) text-h3 font-bold"
        >
          {t('credentialDefinitions.attributes.stepTitle')}
        </Heading>
        <p className="max-w-150 text-body text-(--typography-color-secondary)">
          {t('credentialDefinitions.attributes.subtitle')}
        </p>
      </div>
      <fieldset className="flex flex-col items-start gap-(--layout-margin-medium)">
        <legend className="mb-(--layout-margin-small) [font:var(--typography-bold-large-body)]">
          {t('credentialDefinitions.attributes.title')}
        </legend>
        {attributes.length === 0 ? (
          <p className="text-small-body text-(--typography-color-secondary)">
            {t('credentialDefinitions.attributes.empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-(--layout-margin-small) w-full">
            {attributes.map((attribute, index) => (
              <li
                key={attribute.id}
                draggable
                onDragStart={() => setDragIndex(index)}
                onDragOver={(event) => {
                  event.preventDefault();
                  setOverIndex(index);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragIndex !== null) {
                    setAttributes(move(attributes, dragIndex, index));
                  }
                  endDrag();
                }}
                onDragEnd={endDrag}
                className={cn(
                  'flex items-start gap-3 rounded-(--layout-border-radius-large) border border-(--surface-color-border-default) px-4 py-2 transition-colors',
                  'bg-(--surface-color-background-light-gray)',
                  dragIndex === index && 'opacity-50',
                  overIndex === index &&
                    dragIndex !== null &&
                    dragIndex !== index &&
                    'border-(--surface-color-border-active)',
                )}
              >
                <Button
                  variant="tertiary"
                  isIconButton
                  aria-label={t('credentialDefinitions.attributes.reorder', {
                    index: index + 1,
                  })}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  className="bcds-react-aria-Button medium tertiary icon cursor-grab active:cursor-grabbing"
                >
                  <GripVerticalIcon className="size-5" />
                </Button>
                <TextField
                  className="bcds-react-aria-TextField min-w-0 flex-1"
                  aria-label={t('credentialDefinitions.attributes.name', {
                    index: index + 1,
                  })}
                  aria-describedby={
                    duplicateNames.has(attribute.name.trim())
                      ? duplicateWarningId
                      : undefined
                  }
                  value={attribute.name}
                  isInvalid={duplicateNames.has(attribute.name.trim())}
                  errorMessage={
                    duplicateNames.has(attribute.name.trim())
                      ? t('credentialDefinitions.attributes.duplicateNameError')
                      : undefined
                  }
                  {...{
                    placeholder: t(
                      'credentialDefinitions.attributes.namePlaceholder',
                    ),
                  }}
                  onChange={(value) =>
                    setAttributes(
                      attributes.map((item) =>
                        item.id === attribute.id
                          ? { ...item, name: value }
                          : item,
                      ),
                    )
                  }
                />
                <Select
                  aria-label={t('credentialDefinitions.attributes.type', {
                    index: index + 1,
                  })}
                  className="w-[300px] [&_.bcds-react-aria-Select--Button]:h-[40px] [&_.bcds-react-aria-Select--Button]:min-h-[40px]"
                  size="medium"
                  items={(
                    ['string', 'integer', 'number', 'boolean'] as const
                  ).map((type) => ({
                    id: type,
                    label: t(`credentialDefinitions.attributes.types.${type}`),
                  }))}
                  selectedKey={attribute.type}
                  onSelectionChange={(key) => {
                    if (
                      key === 'string' ||
                      key === 'integer' ||
                      key === 'number' ||
                      key === 'boolean'
                    ) {
                      setAttributes(
                        attributes.map((item) =>
                          item.id === attribute.id
                            ? { ...item, type: key }
                            : item,
                        ),
                      );
                    }
                  }}
                />
                <Button
                  variant="tertiary"
                  isIconButton
                  aria-label={t('credentialDefinitions.attributes.delete', {
                    index: index + 1,
                  })}
                  onPress={() =>
                    setAttributes(
                      attributes.filter((item) => item.id !== attribute.id),
                    )
                  }
                >
                  <TrashIcon className="size-5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button variant="secondary" onPress={addAttribute}>
          <PlusIcon className="size-5" />
          {t('credentialDefinitions.attributes.add')}
        </Button>
      </fieldset>
    </div>
  );
}

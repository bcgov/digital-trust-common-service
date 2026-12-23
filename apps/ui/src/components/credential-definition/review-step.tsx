import { Button, Heading } from '@bcgov/design-system-react-components';
import { useTranslation } from 'react-i18next';

import { EditIcon } from '@/components/common/icons';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/common/table';
import type { Attribute } from '@/components/credential-definition/attributes-step';

interface ReviewDetails {
  credentialName: string;
  version: string;
  description?: string;
  connectorName: string;
  connectorUrl?: string;
  format: string;
}

export function ReviewStep({
  details,
  attributes,
  onEditDetails,
  onEditAttributes,
}: {
  details: ReviewDetails;
  attributes: readonly Attribute[];
  onEditDetails: () => void;
  onEditAttributes: () => void;
}) {
  const { t } = useTranslation();
  const detailFields: {
    label: string;
    value: string;
    secondaryValue?: string;
  }[] = [
    {
      label: t('credentialDefinitions.review.credentialName'),
      value: details.credentialName,
    },
    {
      label: t('credentialDefinitions.review.version'),
      value: details.version,
    },
    {
      label: t('credentialDefinitions.review.connector'),
      value: details.connectorName,
      secondaryValue: details.connectorUrl,
    },
    {
      label: t('credentialDefinitions.review.format'),
      value: details.format,
    },
    ...(details.description
      ? [
          {
            label: t('credentialDefinitions.review.description'),
            value: details.description,
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-(--layout-margin-xlarge)">
      <div className="flex flex-col">
        <Heading
          level={2}
          className="mb-(--layout-margin-xsmall) text-h3 font-bold"
        >
          {t('credentialDefinitions.review.title')}
        </Heading>
        <p className="max-w-150 text-body text-(--typography-color-secondary)">
          {t('credentialDefinitions.review.subtitle')}
        </p>
      </div>
      <div className="flex flex-col gap-(--layout-margin-large)">
        <section className="flex flex-col gap-(--layout-margin-small)">
          <div className="flex items-center justify-between gap-4">
            <Heading
              level={3}
              className="[font:var(--typography-bold-large-body)]"
            >
              {t('credentialDefinitions.review.details')}
            </Heading>
            <Button
              variant="tertiary"
              size="small"
              aria-label={t('credentialDefinitions.review.editDetails')}
              onPress={onEditDetails}
            >
              <EditIcon className="size-4" />
              {t('common.edit')}
            </Button>
          </div>
          <Table className="table-fixed">
            <TableBody>
              {detailFields.map(({ label, value, secondaryValue }) => (
                <TableRow key={label}>
                  <TableCell className="whitespace-normal px-(--layout-padding-medium) py-[12px] text-body text-(--typography-color-primary)">
                    {label}
                  </TableCell>
                  <TableCell className="whitespace-normal px-(--layout-padding-medium) py-[12px] text-body text-(--typography-color-primary)">
                    <span className="break-words font-bold ">
                      {value || t('credentialDefinitions.review.emptyValue')}
                    </span>
                    {secondaryValue && (
                      <span className="block break-all text-small-body">
                        {secondaryValue}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
        <section className="flex flex-col gap-(--layout-margin-small)">
          <div className="flex items-center justify-between gap-4">
            <Heading
              level={3}
              className="[font:var(--typography-bold-large-body)]"
            >
              {t('credentialDefinitions.review.attributesCount', {
                count: attributes.length,
              })}
            </Heading>
            <Button
              variant="tertiary"
              size="small"
              aria-label={t('credentialDefinitions.review.editAttributes')}
              onPress={onEditAttributes}
            >
              <EditIcon className="size-4" />
              {t('common.edit')}
            </Button>
          </div>
          {attributes.length === 0 ? (
            <p className="text-small-body text-(--typography-color-secondary)">
              {t('credentialDefinitions.review.noAttributes')}
            </p>
          ) : (
            <Table className="table-fixed">
              <TableHeader className="bg-(--surface-color-background-light-gray)">
                <TableRow>
                  <TableHead
                    scope="col"
                    className="h-auto w-1/2 p-(--layout-padding-medium) text-small-body font-normal text-black"
                  >
                    {t('credentialDefinitions.review.credentialName')}
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="h-auto w-1/2 p-(--layout-padding-medium) py-(--layout-padding-small) text-small-body font-normal text-black"
                  >
                    {t('credentialDefinitions.review.attributeType')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {attributes.map((attribute) => (
                  <TableRow key={attribute.id}>
                    <TableCell className="break-words whitespace-normal px-(--layout-padding-medium) py-[12px] text-body text-(--typography-color-primary)">
                      {attribute.name}
                    </TableCell>
                    <TableCell className="whitespace-normal px-(--layout-padding-medium) py-[12px] text-body text-(--typography-color-primary)">
                      {t(
                        `credentialDefinitions.attributes.types.${attribute.type}`,
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      </div>
    </div>
  );
}

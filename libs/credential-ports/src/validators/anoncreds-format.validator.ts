import { isRecord } from '@app/common/is-record';
import { Injectable } from '@nestjs/common';

import { FormatValidationIssue } from '../dto/format-validation-issue.dto';
import { CredentialAttribute } from '../dto/offer-credential-request.dto';
import { CredentialFormat } from '../enums/credential-format.enum';
import { FormatValidator } from '../ports/format-validator.port';

import {
  describeValue,
  validateDeclaredAttributes,
  ValueCheck,
} from './claim-type.util';

const PROPERTY_TYPES: readonly unknown[] = [
  'string',
  'integer',
  'number',
  'boolean',
];

function readProperties(
  schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  const { properties } = schema;

  return isRecord(properties) && Object.keys(properties).length > 0
    ? properties
    : undefined;
}

function validateProperty(
  name: string,
  property: unknown,
): FormatValidationIssue[] {
  return name && isRecord(property) && PROPERTY_TYPES.includes(property.type)
    ? []
    : [
        {
          field: `properties.${name}`,
          expected: 'a string, integer, number, or boolean claim type',
          actual: describeValue(property),
          message: `AnonCreds property '${name}' has an invalid semantic type`,
        },
      ];
}

function validateSchemaNameAndVersion(
  schema: Readonly<Record<string, unknown>>,
): FormatValidationIssue[] {
  return (['schema_name', 'schema_version'] as const)
    .filter((field) => {
      const value = schema[field];

      return typeof value !== 'string' || value.trim().length === 0;
    })
    .map((field) => ({
      field,
      expected: 'a non-empty string',
      actual: describeValue(schema[field]),
      message: `AnonCreds schema must declare a non-empty ${field}`,
    }));
}

// ACA-Py encodes predicate values as strings, so values are never unwrapped.
const stringValue: ValueCheck<unknown> = ({ name, value }) =>
  typeof value === 'string'
    ? undefined
    : {
        field: name,
        expected: 'a string value',
        actual: describeValue(value),
        message:
          'AnonCreds attribute values must be strings; ACA-Py encodes predicate values as strings internally',
      };

/**
 * Validates AnonCreds schema_definitions and offered attributes.
 *
 * Rules:
 * - The schema declares semantic JSON Schema properties, schema_name, and
 *   schema_version.
 * - Attributes are flat name/value string pairs (no nesting).
 * - Every attribute name must exactly match a declared property; no extras.
 * - Values are always strings; ACA-Py encodes predicate values as strings
 *   internally, so numeric-looking values are not unwrapped here.
 */
@Injectable()
export class AnonCredsFormatValidator implements FormatValidator {
  public readonly format = CredentialFormat.AnonCreds;

  public validateSchema(
    schema: Readonly<Record<string, unknown>>,
  ): readonly FormatValidationIssue[] {
    const properties = readProperties(schema);

    return [
      ...(properties
        ? Object.entries(properties).flatMap(([name, property]) =>
            validateProperty(name, property),
          )
        : [
            {
              field: 'properties',
              expected: 'a non-empty object of claim schemas',
              actual: describeValue(schema.properties),
              message:
                'AnonCreds schema must declare properties as a non-empty object',
            },
          ]),
      ...validateSchemaNameAndVersion(schema),
    ];
  }

  public validateAttributes(
    schema: Readonly<Record<string, unknown>>,
    attributes: readonly CredentialAttribute[],
  ): readonly FormatValidationIssue[] {
    const properties = readProperties(schema);

    if (!properties) {
      return [
        {
          field: 'properties',
          expected: 'a non-empty object of claim schemas',
          actual: describeValue(schema.properties),
          message:
            'Cannot validate attributes: AnonCreds schema properties are missing or invalid',
        },
      ];
    }

    return validateDeclaredAttributes(
      new Map(Object.entries(properties)),
      attributes,
      { noun: 'Attribute', schema: 'the credential definition schema' },
      stringValue,
    );
  }
}

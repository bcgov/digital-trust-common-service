import { isRecord } from '@app/common/is-record';
import { Injectable } from '@nestjs/common';

import { FormatValidationIssue } from '../dto/format-validation-issue.dto';
import { CredentialAttribute } from '../dto/offer-credential-request.dto';
import { CredentialFormat } from '../enums/credential-format.enum';
import { FormatValidator } from '../ports/format-validator.port';

import {
  claimTypeCheck,
  describeValue,
  isClaimType,
  readClaimTypes,
  validateDeclaredAttributes,
} from './claim-type.util';

function validateVct(vct: unknown): FormatValidationIssue[] {
  return typeof vct === 'string' && vct.trim().length > 0
    ? []
    : [
        {
          field: 'vct',
          expected: 'a non-empty string',
          actual: describeValue(vct),
          message:
            'SD-JWT schema must declare a non-empty vct (credential type)',
        },
      ];
}

function validateClaimDeclaration(
  name: string,
  declaration: unknown,
): FormatValidationIssue[] {
  const field = `claims.${name}`;

  if (!isRecord(declaration)) {
    return [
      {
        field,
        expected: 'an object with a `type` field',
        actual: describeValue(declaration),
        message: `SD-JWT claim '${name}' must declare its type as an object`,
      },
    ];
  }

  const { type, disclosable } = declaration;

  return [
    ...(isClaimType(type)
      ? []
      : [
          {
            field: `${field}.type`,
            expected: 'one of: string, number, boolean, array, object',
            actual: describeValue(type),
            message: `SD-JWT claim '${name}' declares an unsupported type`,
          },
        ]),
    ...(disclosable === undefined || typeof disclosable === 'boolean'
      ? []
      : [
          {
            field: `${field}.disclosable`,
            expected: 'a boolean',
            actual: describeValue(disclosable),
            message: `SD-JWT claim '${name}' disclosable flag must be a boolean`,
          },
        ]),
  ];
}

function validateClaims(claims: unknown): FormatValidationIssue[] {
  if (!isRecord(claims) || Object.keys(claims).length === 0) {
    return [
      {
        field: 'claims',
        expected: 'a non-empty object mapping claim names to declarations',
        actual: describeValue(claims),
        message: 'SD-JWT schema must declare at least one claim',
      },
    ];
  }

  return Object.entries(claims).flatMap(([name, declaration]) =>
    validateClaimDeclaration(name, declaration),
  );
}

/**
 * Validates SD-JWT VC schema_definitions and offered claims.
 *
 * Rules:
 * - The schema declares a non-empty vct and a claims map of name -> { type,
 *   disclosable? }, where type is one of string/number/boolean/array/object.
 * - Every schema claim is required in the offered attributes; no extras.
 * - CredentialAttribute.value is always a string on the wire, so a claim
 *   typed as anything but `string` is validated by parsing the raw value as
 *   its JSON literal (see claim-type.util for the rationale).
 * - `disclosable` only records which claims may be selectively withheld at
 *   presentation time; it does not affect whether a claim is required here.
 */
@Injectable()
export class SdJwtFormatValidator implements FormatValidator {
  public readonly format = CredentialFormat.SdJwtVc;

  public validateSchema(
    schema: Readonly<Record<string, unknown>>,
  ): readonly FormatValidationIssue[] {
    return [...validateVct(schema.vct), ...validateClaims(schema.claims)];
  }

  public validateAttributes(
    schema: Readonly<Record<string, unknown>>,
    attributes: readonly CredentialAttribute[],
  ): readonly FormatValidationIssue[] {
    const claims = readClaimTypes(schema.claims);

    if (!claims) {
      return [
        {
          field: 'claims',
          expected: 'a non-empty object mapping claim names to declarations',
          actual: describeValue(schema.claims),
          message:
            'Cannot validate claims: SD-JWT schema claims is missing or invalid',
        },
      ];
    }

    return validateDeclaredAttributes(
      claims,
      attributes,
      { noun: 'Claim', schema: 'the SD-JWT schema' },
      claimTypeCheck('Claim'),
    );
  }
}

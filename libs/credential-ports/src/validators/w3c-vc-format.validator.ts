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

// The base VC context every credential must anchor to, per the VC Data
// Model. Accepting either major version keeps this validator usable while
// issuers migrate from v1 to v2.
const BASE_CONTEXTS: readonly string[] = [
  'https://www.w3.org/2018/credentials/v1',
  'https://www.w3.org/ns/credentials/v2',
];

// Contexts this deployment trusts. Anything outside this list is rejected
// rather than dereferenced, so a credential definition cannot point holders
// or verifiers at an arbitrary, attacker-controlled JSON-LD document.
const ALLOWED_CONTEXTS: readonly string[] = [
  ...BASE_CONTEXTS,
  'https://www.w3.org/2018/credentials/examples/v1',
  'https://w3id.org/security/suites/ed25519-2020/v1',
  'https://w3id.org/security/suites/jws-2020/v1',
  'https://w3id.org/citizenship/v1',
];

const BASE_TYPE = 'VerifiableCredential';

function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0)
  );
}

function validateContext(context: unknown): FormatValidationIssue[] {
  if (!isNonEmptyStringArray(context)) {
    return [
      {
        field: '@context',
        expected: 'a non-empty array of context URL strings',
        actual: describeValue(context),
        message: 'W3C VC schema must declare a non-empty @context array',
      },
    ];
  }

  const disallowed = context.filter((url) => !ALLOWED_CONTEXTS.includes(url));

  return [
    ...(disallowed.length === 0
      ? []
      : [
          {
            field: '@context',
            expected: `each URL to be one of: ${ALLOWED_CONTEXTS.join(', ')}`,
            actual: describeValue(disallowed),
            message:
              'W3C VC schema @context contains a URL that is not in the allowed list',
          },
        ]),
    ...(context.some((url) => BASE_CONTEXTS.includes(url))
      ? []
      : [
          {
            field: '@context',
            expected: `at least one of: ${BASE_CONTEXTS.join(', ')}`,
            actual: describeValue(context),
            message: 'W3C VC schema @context must include the base VC context',
          },
        ]),
  ];
}

function validateType(type: unknown): FormatValidationIssue[] {
  if (!isNonEmptyStringArray(type)) {
    return [
      {
        field: 'type',
        expected: 'a non-empty array of type strings',
        actual: describeValue(type),
        message: 'W3C VC schema must declare a non-empty type array',
      },
    ];
  }

  return [
    ...(type.includes(BASE_TYPE)
      ? []
      : [
          {
            field: 'type',
            expected: `an array including '${BASE_TYPE}'`,
            actual: describeValue(type),
            message: `W3C VC schema type array must include the base '${BASE_TYPE}' type`,
          },
        ]),
    ...(type.some((value) => value !== BASE_TYPE)
      ? []
      : [
          {
            field: 'type',
            expected: `an array including a specific type in addition to '${BASE_TYPE}'`,
            actual: describeValue(type),
            message:
              'W3C VC schema type array must include a specific type from the credential definition',
          },
        ]),
  ];
}

function validateCredentialSubjectDeclaration(
  name: string,
  declaration: unknown,
): FormatValidationIssue[] {
  return isRecord(declaration) && isClaimType(declaration.type)
    ? []
    : [
        {
          field: `credentialSubject.${name}`,
          expected:
            'an object whose `type` is one of: string, number, boolean, array, object',
          actual: describeValue(declaration),
          message: `W3C VC credentialSubject field '${name}' must declare a supported type`,
        },
      ];
}

function validateCredentialSubject(
  credentialSubject: unknown,
): FormatValidationIssue[] {
  if (
    !isRecord(credentialSubject) ||
    Object.keys(credentialSubject).length === 0
  ) {
    return [
      {
        field: 'credentialSubject',
        expected: 'a non-empty object mapping field names to declarations',
        actual: describeValue(credentialSubject),
        message:
          'W3C VC schema must declare at least one credentialSubject field',
      },
    ];
  }

  return Object.entries(credentialSubject).flatMap(([name, declaration]) =>
    validateCredentialSubjectDeclaration(name, declaration),
  );
}

/**
 * Validates W3C Verifiable Credential schema_definitions and offered
 * credentialSubject attributes.
 *
 * Rules:
 * - @context is a non-empty array whose entries are all in an allowed list
 *   (preventing arbitrary JSON-LD context injection) and includes the base
 *   VC context.
 * - type is a non-empty array including the base 'VerifiableCredential'
 *   type plus at least one specific type from the credential definition.
 * - credentialSubject declares a non-empty map of field name -> { type },
 *   matching the same JSON types SD-JWT uses.
 * - Every credentialSubject field is required in the offered attributes; no
 *   extras. CredentialAttribute.value is always a string on the wire, so
 *   non-string fields are validated by parsing the raw value as its JSON
 *   literal (see claim-type.util).
 */
@Injectable()
export class W3cVcFormatValidator implements FormatValidator {
  public readonly format = CredentialFormat.JsonLd;

  public validateSchema(
    schema: Readonly<Record<string, unknown>>,
  ): readonly FormatValidationIssue[] {
    return [
      ...validateContext(schema['@context']),
      ...validateType(schema.type),
      ...validateCredentialSubject(schema.credentialSubject),
    ];
  }

  public validateAttributes(
    schema: Readonly<Record<string, unknown>>,
    attributes: readonly CredentialAttribute[],
  ): readonly FormatValidationIssue[] {
    const credentialSubject = readClaimTypes(schema.credentialSubject);

    if (!credentialSubject) {
      return [
        {
          field: 'credentialSubject',
          expected: 'a non-empty object mapping field names to declarations',
          actual: describeValue(schema.credentialSubject),
          message:
            'Cannot validate attributes: W3C VC schema credentialSubject is missing or invalid',
        },
      ];
    }

    return validateDeclaredAttributes(
      credentialSubject,
      attributes,
      {
        noun: 'Attribute',
        schema: 'the W3C VC credentialSubject schema',
      },
      claimTypeCheck('Attribute'),
    );
  }
}

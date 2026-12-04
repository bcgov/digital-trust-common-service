import { isRecord } from '@app/common/is-record';

import { OfferCredentialRequest } from '../dto/offer-credential-request.dto';
import { PresentationRequest } from '../dto/presentation-request.dto';
import { CredentialFormat } from '../enums/credential-format.enum';
import { ValidationError } from '../errors/adapter-error';

const credentialFormats: readonly CredentialFormat[] =
  Object.values(CredentialFormat);

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

// Collects the messages whose condition failed, in declaration order.
function failures(
  checks: readonly (readonly [boolean, string])[],
): ValidationError | null {
  const issues = checks.flatMap(([ok, issue]) => (ok ? [] : [issue]));

  return issues.length === 0 ? null : new ValidationError(issues);
}

// Returns null if valid, otherwise a ValidationError listing all problems.
export function validateOfferCredentialRequest(
  req: OfferCredentialRequest,
): ValidationError | null {
  if (!isRecord(req)) {
    return new ValidationError(['request must be a non-null object']);
  }

  return failures([
    [credentialFormats.includes(req.format), 'format is required/invalid'],
    [isRecord(req.claims), 'claims must be a non-null object'],
    [
      isRecord(req.schemaDefinition),
      'schemaDefinition must be a non-null object',
    ],
  ]);
}

function predicateChecks(predicate: unknown): [boolean, string][] {
  const valid = isRecord(predicate);

  return [
    [
      valid && hasText(predicate.name),
      'requestedPredicate name must not be empty',
    ],
    [
      valid && hasText(predicate.pType),
      'requestedPredicate pType must not be empty',
    ],
    [
      valid &&
        typeof predicate.pValue === 'number' &&
        !Number.isNaN(predicate.pValue),
      'requestedPredicate pValue must be numeric',
    ],
  ];
}

// Returns null if valid, otherwise a ValidationError listing all problems.
export function validatePresentationRequest(
  req: PresentationRequest,
): ValidationError | null {
  if (!isRecord(req)) {
    return new ValidationError(['request must be a non-null object']);
  }

  const requestedAttributes: unknown = req.requestedAttributes;
  const requestedPredicates: unknown = req.requestedPredicates;

  return failures([
    [hasText(req.name), 'name must not be empty'],
    ...(isReadonlyArray(requestedAttributes) && requestedAttributes.length > 0
      ? requestedAttributes.map((attribute): [boolean, string] => [
          isRecord(attribute) && hasText(attribute.name),
          'requestedAttribute name must not be empty',
        ])
      : [[false, 'requestedAttributes must not be empty'] as const]),
    ...(requestedPredicates === undefined
      ? []
      : isReadonlyArray(requestedPredicates)
        ? requestedPredicates.flatMap(predicateChecks)
        : [[false, 'requestedPredicates must be an array'] as const]),
  ]);
}

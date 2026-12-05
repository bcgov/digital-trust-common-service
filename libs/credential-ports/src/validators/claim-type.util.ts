// Shared helpers for the format validators: claim-type checks plus the
// attribute-versus-declaration rules every format applies the same way.

import { isRecord } from '@app/common/is-record';

import { FormatValidationIssue } from '../dto/format-validation-issue.dto';
import { CredentialAttribute } from '../dto/offer-credential-request.dto';

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Checks a wire-format attribute value against a declared claim type.
 *
 * CredentialAttribute.value is always a string on the port-level DTO (it is
 * the wire format for every credential format, mirroring how AnonCreds
 * encodes predicate values as strings). A claim declared as `string` is
 * satisfied by the raw value as-is; every other declared type is satisfied
 * only when the raw value is the JSON literal of that type (e.g. `"42"` for
 * a number, `"true"` for a boolean, `"[1,2]"` for an array), so it can be
 * parsed back to confirm the type the schema promised. Keyed by ClaimType so
 * a new type fails to compile until it has a check.
 */
const CLAIM_TYPE_CHECKS = {
  string: () => true,
  number: (raw: string) => Number.isFinite(parseJson(raw)),
  boolean: (raw: string) => typeof parseJson(raw) === 'boolean',
  array: (raw: string) => Array.isArray(parseJson(raw)),
  object: (raw: string) => isRecord(parseJson(raw)),
} as const satisfies Record<string, (raw: string) => boolean>;

// JSON types a schema may declare for a claim.
export type ClaimType = keyof typeof CLAIM_TYPE_CHECKS;

export function isClaimType(value: unknown): value is ClaimType {
  return typeof value === 'string' && Object.hasOwn(CLAIM_TYPE_CHECKS, value);
}

export function matchesClaimType(rawValue: string, type: ClaimType): boolean {
  // Re-checked so an unchecked cast cannot index past the table.
  return isClaimType(type) && CLAIM_TYPE_CHECKS[type](rawValue);
}

export function describeValue(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }

  try {
    return JSON.stringify(value) ?? '[unserializable value]';
  } catch {
    return '[unserializable value]';
  }
}

/**
 * Reads a `{ name: { type } }` declaration map into claim types, or
 * undefined when it is empty or any entry is malformed. A Map rather than a
 * plain object because names come from the caller-controlled schema, and a
 * name like `__proto__` must stay an ordinary key.
 */
export function readClaimTypes(
  declarations: unknown,
): ReadonlyMap<string, ClaimType> | undefined {
  if (!isRecord(declarations)) {
    return undefined;
  }

  const entries = Object.entries(declarations);
  const typed = entries.flatMap(([name, declaration]) =>
    isRecord(declaration) && isClaimType(declaration.type)
      ? [[name, declaration.type] as const]
      : [],
  );

  return entries.length > 0 && typed.length === entries.length
    ? new Map(typed)
    : undefined;
}

export interface AttributeWording {
  // Capitalised noun used in messages, e.g. 'Attribute' or 'Claim'.
  readonly noun: string;
  // Where undeclared names were looked for, e.g. 'the SD-JWT schema'.
  readonly schema: string;
}

export type ValueCheck<D> = (
  attribute: CredentialAttribute,
  declaration: D,
) => FormatValidationIssue | undefined;

/**
 * The attribute rules shared by every format: each declared name must be
 * supplied exactly once, nothing undeclared may be supplied, and each value
 * must pass the format's own check against its declaration.
 */
export function validateDeclaredAttributes<D>(
  declared: ReadonlyMap<string, D>,
  attributes: readonly CredentialAttribute[],
  wording: AttributeWording,
  checkValue: ValueCheck<D>,
): FormatValidationIssue[] {
  const { noun, schema } = wording;
  const supplied = new Set(attributes.map(({ name }) => name));
  // Reversed so the earliest index of each name is the one that survives.
  const firstIndex = new Map(
    attributes.map(({ name }, index) => [name, index] as const).reverse(),
  );

  const checkAttribute = (
    attribute: CredentialAttribute,
    index: number,
  ): FormatValidationIssue | undefined => {
    const { name } = attribute;
    const declaration = declared.get(name);

    if (firstIndex.get(name) !== index) {
      return {
        field: name,
        expected: 'a single value',
        actual: `duplicate ${noun.toLowerCase()}`,
        message: `${noun} '${name}' was supplied more than once`,
      };
    }

    if (declaration === undefined) {
      return {
        field: name,
        expected: `one of: ${[...declared.keys()].join(', ')}`,
        actual: name,
        message: `${noun} '${name}' is not declared in ${schema}`,
      };
    }

    return checkValue(attribute, declaration);
  };

  return [
    ...attributes.flatMap((attribute, index) => {
      const issue = checkAttribute(attribute, index);

      return issue ? [issue] : [];
    }),
    ...[...declared.keys()]
      .filter((name) => !supplied.has(name))
      .map((name) => ({
        field: name,
        expected: 'a value',
        actual: 'missing',
        message: `Required ${noun.toLowerCase()} '${name}' was not supplied`,
      })),
  ];
}

// ValueCheck for formats whose declarations are JSON claim types.
export function claimTypeCheck(noun: string): ValueCheck<ClaimType> {
  return ({ name, value }, type) =>
    matchesClaimType(value, type)
      ? undefined
      : {
          field: name,
          expected: `a ${type} value`,
          actual: describeValue(value),
          message: `${noun} '${name}' does not match its declared type '${type}'`,
        };
}

import { BadRequestException } from '@nestjs/common';
import { DcqlCredentialQuery } from 'dcql';
import { z } from 'zod';

// Reused from the library unchanged, so ids follow the OpenID4VP DCQL rule.
const { id: zId } = DcqlCredentialQuery.zSdJwtVc.shape;

const zAuthorityValues = z.array(z.string().min(1)).nonempty();

// Service-defined: an AnonCreds claim or predicate targets one attribute, so
// the path has a single segment.
const zAttributePath = z
  .array(z.string().min(1))
  .length(1, 'A path must be a single attribute name');

// DCQL value matching is not offered for AnonCreds claims.
const zClaim = z.strictObject({ id: zId, path: zAttributePath });

// Service-defined: the library only knows aki, etsi_tl and openid_federation.
const zTrustedAuthority = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('did'), values: zAuthorityValues }),
  z.strictObject({
    type: z.literal('anoncreds_cred_def'),
    values: zAuthorityValues,
  }),
]);

// Service-defined: the library has no 'anoncreds' format and strips unknown
// properties instead of rejecting them.
const zCredentialQuery = z.strictObject({
  id: zId,
  format: z.literal('anoncreds'),
  meta: z
    .strictObject({ schema_id_values: zAuthorityValues.optional() })
    .optional(),
  trusted_authorities: z.array(zTrustedAuthority).nonempty(),
  claims: z.array(zClaim).nonempty().optional(),
});

const zDcqlQuery = z.strictObject({
  credentials: z.array(zCredentialQuery).nonempty(),
});

const PREDICATE_VALUE_MESSAGE =
  'A predicate value must be a 32-bit integer or a single {{…}} template';

// Only the slot shape is checked here; what a template may contain is the
// template checker's job.
const zPredicateValue = z.union(
  [
    z.int32(PREDICATE_VALUE_MESSAGE),
    z
      .string(PREDICATE_VALUE_MESSAGE)
      .regex(/^\{\{[^{}]+\}\}$/, PREDICATE_VALUE_MESSAGE),
  ],
  PREDICATE_VALUE_MESSAGE,
);

// Service-defined: DCQL has no predicates, so they sit beside the query.
const zPredicate = z.strictObject({
  id: zId,
  credential: zId,
  path: zAttributePath,
  op: z.enum(['>=', '>', '<=', '<']),
  value: zPredicateValue,
});

const zQuery = z.strictObject({
  query: zDcqlQuery,
  predicates: z.array(zPredicate).nonempty().optional(),
});

export type AnonCredsClaim = z.output<typeof zClaim>;
export type AnonCredsTrustedAuthority = z.output<typeof zTrustedAuthority>;
export type AnonCredsCredentialQuery = z.output<typeof zCredentialQuery>;
export type AnonCredsDcqlQuery = z.output<typeof zDcqlQuery>;
export type AnonCredsPredicate = z.output<typeof zPredicate>;

/** What a verification profile stores for AnonCreds. */
export type AnonCredsQuery = z.output<typeof zQuery>;

type IssuePath = (string | number)[];

export interface AnonCredsQueryIssue {
  path: IssuePath;
  message: string;
}

export type AnonCredsQueryResult =
  | { valid: true; value: AnonCredsQuery }
  | { valid: false; issues: AnonCredsQueryIssue[] };

// AnonCreds compares attribute names ignoring case and spaces.
const canonicalName = (name: string): string =>
  name.replaceAll(' ', '').toLowerCase();

function collectDuplicateIdIssues(
  items: readonly { id: string }[],
  path: IssuePath,
): AnonCredsQueryIssue[] {
  const issues: AnonCredsQueryIssue[] = [];
  const seen = new Set<string>();
  items.forEach(({ id }, index) => {
    if (seen.has(id)) {
      issues.push({
        path: [...path, index, 'id'],
        message: `The id '${id}' is used more than once`,
      });
    }
    seen.add(id);
  });
  return issues;
}

function collectPredicateCredentialIssues(
  credentials: readonly AnonCredsCredentialQuery[],
  predicates: readonly AnonCredsPredicate[],
): AnonCredsQueryIssue[] {
  const issues: AnonCredsQueryIssue[] = [];
  const credentialIds = new Set(credentials.map(({ id }) => id));
  predicates.forEach(({ credential }, index) => {
    if (!credentialIds.has(credential)) {
      issues.push({
        path: ['predicates', index, 'credential'],
        message: `No credential query has the id '${credential}'`,
      });
    }
  });
  return issues;
}

function collectAttributeSpellingIssues(
  attributes: readonly { name: string; path: IssuePath }[],
): AnonCredsQueryIssue[] {
  const issues: AnonCredsQueryIssue[] = [];
  const spellings = new Map<string, string>();
  for (const attribute of attributes) {
    const canonical = canonicalName(attribute.name);
    const first = spellings.get(canonical);
    if (first === undefined) {
      spellings.set(canonical, attribute.name);
    } else if (first !== attribute.name) {
      issues.push({
        path: attribute.path,
        message: `'${attribute.name}' and '${first}' are the same attribute to AnonCreds, which ignores case and spaces in names`,
      });
    }
  }
  return issues;
}

function collectCredentialAttributeIssues(
  credential: AnonCredsCredentialQuery,
  index: number,
  predicates: readonly AnonCredsPredicate[],
): AnonCredsQueryIssue[] {
  const path: IssuePath = ['query', 'credentials', index];
  const claims = credential.claims ?? [];
  const issues = collectDuplicateIdIssues(claims, [...path, 'claims']);
  const attributes = [
    ...claims.map((claim, claimIndex) => ({
      name: claim.path[0],
      path: [...path, 'claims', claimIndex, 'path'],
    })),
    ...predicates.flatMap((predicate, predicateIndex) =>
      predicate.credential === credential.id
        ? [
            {
              name: predicate.path[0],
              path: ['predicates', predicateIndex, 'path'],
            },
          ]
        : [],
    ),
  ];
  if (attributes.length === 0) {
    issues.push({
      path,
      message: 'A credential query needs at least one claim or predicate',
    });
  }
  return [...issues, ...collectAttributeSpellingIssues(attributes)];
}

// Rules that span more than one part of an already well-formed query.
function crossFieldIssues({
  query,
  predicates = [],
}: AnonCredsQuery): AnonCredsQueryIssue[] {
  return [
    ...collectDuplicateIdIssues(query.credentials, ['query', 'credentials']),
    ...collectDuplicateIdIssues(predicates, ['predicates']),
    ...collectPredicateCredentialIssues(query.credentials, predicates),
    ...query.credentials.flatMap((credential, index) =>
      collectCredentialAttributeIssues(credential, index, predicates),
    ),
  ];
}

function structuralIssues(error: z.ZodError): AnonCredsQueryIssue[] {
  return error.issues.flatMap((issue) => {
    const path = issue.path.map((segment) =>
      typeof segment === 'number' ? segment : String(segment),
    );
    return issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => ({
          path: [...path, key],
          message: 'Unknown property',
        }))
      : [{ path, message: issue.message }];
  });
}

export function parseAnonCredsQuery(input: unknown): AnonCredsQueryResult {
  const result = zQuery.safeParse(input);
  if (result.success) {
    const issues = crossFieldIssues(result.data);
    return issues.length === 0
      ? { valid: true, value: result.data }
      : { valid: false, issues };
  }
  return { valid: false, issues: structuralIssues(result.error) };
}

/** Returns the validated query, or throws a 400 listing every issue. */
export function validateAnonCredsQuery(input: unknown): AnonCredsQuery {
  const result = parseAnonCredsQuery(input);
  if (!result.valid) {
    throw new BadRequestException({
      code: 'BAD_REQUEST',
      message: 'AnonCreds query failed validation',
      details: result.issues,
    });
  }
  return result.value;
}

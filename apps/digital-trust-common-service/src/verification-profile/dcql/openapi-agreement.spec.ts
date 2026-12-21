import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BadRequestException } from '@nestjs/common';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

import { deriveVariablesSchema } from '../verification-parameters';

import { parseAnonCredsQuery } from './anoncreds-query';

const openapi = parse(
  readFileSync(resolve(__dirname, '../../../../../docs/openapi.yaml'), 'utf8'),
) as { components: object };

// The query shape is written twice: as OpenAPI components in docs/openapi.yaml
// and as the validator's schema. Every sample here must get the same verdict
// from both, so a change to one that is not made in the other fails. Samples
// vary the shape only; the rules that span the query cannot be expressed in
// the OpenAPI components.
describe('AnonCreds query: OpenAPI components agree with the validator', () => {
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema({ $id: 'openapi', components: openapi.components });
  // The profile schema that will hold these two fields is not in the spec yet.
  const acceptedByOpenApi = ajv.compile({
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { $ref: 'openapi#/components/schemas/VerificationQuery' },
      predicates: {
        type: 'array',
        minItems: 1,
        items: { $ref: 'openapi#/components/schemas/VerificationPredicate' },
      },
    },
  });

  const credential = {
    id: 'person',
    format: 'anoncreds',
    meta: { schema_id_values: ['Th7MpTaRZVRYnPiabds81Y:2:Person:1.0'] },
    trusted_authorities: [{ type: 'did', values: ['did:indy:issuer'] }],
    claims: [{ id: 'given_name', path: ['given_name'] }],
  };
  const predicate = {
    id: 'adult',
    credential: 'person',
    path: ['birthdate_dateint'],
    op: '<=',
    value: '{{dateint (years_before @today 19)}}',
  };
  const query = { credentials: [credential] };
  const withCredential = (overrides: object): object => ({
    query: { credentials: [{ ...credential, ...overrides }] },
  });
  const withClaim = (claim: object): object =>
    withCredential({ claims: [claim] });
  const withAuthority = (authority: object): object =>
    withCredential({ trusted_authorities: [authority] });
  const withPredicate = (overrides: object): object => ({
    query,
    predicates: [{ ...predicate, ...overrides }],
  });

  const accepted: [string, object][] = [
    ['a query without predicates', { query }],
    ['a query with a template predicate', withPredicate({})],
    ['an integer predicate value', withPredicate({ value: 19 })],
    ['the largest int32 value', withPredicate({ value: 2147483647 })],
    ['the smallest int32 value', withPredicate({ value: -2147483648 })],
    [
      'a credential definition authority',
      withAuthority({
        type: 'anoncreds_cred_def',
        values: ['issuer:3:CL:1:t'],
      }),
    ],
    ['no meta', withCredential({ meta: undefined })],
    ['an empty meta', withCredential({ meta: {} })],
  ];

  const rejected: [string, object][] = [
    ['no query', {}],
    ['no credential queries', { query: { credentials: [] } }],
    ['a property beside the query', { query, credential_sets: [] }],
    ['credential_sets', { query: { ...query, credential_sets: [] } }],
    ['another format', withCredential({ format: 'dc+sd-jwt' })],
    ['an invalid id', withCredential({ id: 'not valid!' })],
    ['an empty id', withCredential({ id: '' })],
    ['multiple', withCredential({ multiple: true })],
    ['claim_sets', withCredential({ claim_sets: [['given_name']] })],
    ['no trusted authorities', withCredential({ trusted_authorities: [] })],
    [
      'missing trusted authorities',
      withCredential({ trusted_authorities: undefined }),
    ],
    [
      'an OpenID4VP authority type',
      withAuthority({ type: 'aki', values: ['x'] }),
    ],
    ['an authority without values', withAuthority({ type: 'did', values: [] })],
    ['a blank authority value', withAuthority({ type: 'did', values: [''] })],
    [
      'an unknown authority property',
      withAuthority({ type: 'did', values: ['x'], trusted: true }),
    ],
    ['no schema ids', withCredential({ meta: { schema_id_values: [] } })],
    [
      'an unknown meta property',
      withCredential({ meta: { vct_values: ['x'] } }),
    ],
    ['an empty claims list', withCredential({ claims: [] })],
    ['claim values', withClaim({ id: 'a', path: ['a'], values: ['1'] })],
    ['a claim without an id', withClaim({ path: ['a'] })],
    ['a multi-segment claim path', withClaim({ id: 'a', path: ['a', 'b'] })],
    ['an empty claim path', withClaim({ id: 'a', path: [] })],
    ['a numeric claim path segment', withClaim({ id: 'a', path: [0] })],
    ['a blank attribute name', withClaim({ id: 'a', path: [''] })],
    ['an empty predicates list', { query, predicates: [] }],
    ['a value above int32', withPredicate({ value: 2147483648 })],
    ['a value below int32', withPredicate({ value: -2147483649 })],
    ['a fractional value', withPredicate({ value: 19.5 })],
    ['a numeric string value', withPredicate({ value: '19' })],
    ['text around a template', withPredicate({ value: 'age {{x}}' })],
    ['two templates in one value', withPredicate({ value: '{{a}}{{b}}' })],
    ['an unsupported operator', withPredicate({ op: '==' })],
    ['a multi-segment predicate path', withPredicate({ path: ['a', 'b'] })],
    ['an unknown predicate property', withPredicate({ restrictions: [] })],
    ['a predicate without a value', withPredicate({ value: undefined })],
    ['an invalid credential reference', withPredicate({ credential: 'a b' })],
  ];

  const verdicts = (
    sample: object,
  ): { openapi: boolean; validator: boolean } => {
    // Drops properties set to undefined, as a JSON request body would.
    const body: unknown = JSON.parse(JSON.stringify(sample));
    return {
      openapi: acceptedByOpenApi(body),
      validator: parseAnonCredsQuery(body).valid,
    };
  };

  it.each(accepted)('both accept %s', (_label, sample) => {
    expect(verdicts(sample)).toEqual({ openapi: true, validator: true });
  });

  it.each(rejected)('both reject %s', (_label, sample) => {
    expect(verdicts(sample)).toEqual({ openapi: false, validator: false });
  });
});

describe('Verification parameter OpenAPI components', () => {
  const ajv = new Ajv({ strict: false });
  ajv.addSchema({ $id: 'openapi', components: openapi.components });
  const acceptsParameters = ajv.compile({
    $ref: 'openapi#/components/schemas/VerificationParameters',
  });
  const acceptsVariablesSchema = ajv.compile({
    $ref: 'openapi#/components/schemas/VerificationVariablesSchema',
  });
  const parameters = {
    minimum_age: {
      type: 'integer',
      minimum: 19,
      maximum: 100,
      default: 19,
    },
  };
  const variablesSchema = {
    type: 'object',
    properties: parameters,
    required: [],
    additionalProperties: false,
  };
  const acceptedByParameterValidator = (value: unknown): boolean => {
    try {
      deriveVariablesSchema(value);
      return true;
    } catch (error) {
      if (error instanceof BadRequestException) return false;
      throw error;
    }
  };

  it.each([
    ['no parameters', {}],
    ['an integer with bounds and a default', parameters],
    ['a fractional number', { threshold: { type: 'number', default: 1.5 } }],
    ['a false default', { flag: { type: 'boolean', default: false } }],
    ['a zero default', { count: { type: 'integer', default: 0 } }],
    ['an empty string default', { label: { type: 'string', default: '' } }],
    ['a date', { date: { type: 'string', format: 'date' } }],
    ['a timestamp', { instant: { type: 'string', format: 'date-time' } }],
    ['an integer enum', { age: { type: 'integer', enum: [19, 21] } }],
  ])('accepts %s', (_label, value) => {
    expect(acceptsParameters(value)).toBe(true);
    expect(acceptedByParameterValidator(value)).toBe(true);
  });

  it.each([
    ['a missing type', { age: { minimum: 19 } }],
    ['an uppercase name', { Age: { type: 'integer' } }],
    ['a system data name', { '@today': { type: 'string' } }],
    ['a name with a final newline', { 'age\n': { type: 'integer' } }],
    [
      'a name longer than 64 characters',
      { ['a'.repeat(65)]: { type: 'string' } },
    ],
    ['an object parameter', { nested: { type: 'object' } }],
    ['an array parameter', { list: { type: 'array' } }],
    ['a null parameter', { empty: { type: 'null' } }],
    ['an unknown keyword', { age: { type: 'integer', multipleOf: 2 } }],
    ['a string bound', { age: { type: 'integer', minimum: '19' } }],
    ['bounds on a string', { date: { type: 'string', minimum: 19 } }],
    ['a format on a number', { age: { type: 'integer', format: 'date' } }],
    ['an unsupported format', { date: { type: 'string', format: 'email' } }],
    [
      'an incorrectly typed default',
      { age: { type: 'integer', default: '19' } },
    ],
    [
      'an incorrectly typed enum',
      { age: { type: 'integer', enum: [19, '21'] } },
    ],
    ['an empty enum', { age: { type: 'integer', enum: [] } }],
    ['a duplicate enum value', { age: { type: 'integer', enum: [19, 19] } }],
  ])('rejects %s', (_label, value) => {
    expect(acceptsParameters(value)).toBe(false);
    expect(acceptedByParameterValidator(value)).toBe(false);
  });

  it('accepts the name and parameter-count limits, but rejects overflow', () => {
    const longestName = { ['a'.repeat(64)]: { type: 'integer' } };
    expect(acceptsParameters(longestName)).toBe(true);
    expect(acceptedByParameterValidator(longestName)).toBe(true);
    const atLimit = Object.fromEntries(
      Array.from({ length: 64 }, (_value, index) => [
        `parameter_${index}`,
        { type: 'integer' },
      ]),
    );
    expect(acceptsParameters(atLimit)).toBe(true);
    expect(acceptedByParameterValidator(atLimit)).toBe(true);
    expect(
      acceptsParameters({ ...atLimit, overflow: { type: 'integer' } }),
    ).toBe(false);
    expect(
      acceptedByParameterValidator({
        ...atLimit,
        overflow: { type: 'integer' },
      }),
    ).toBe(false);
  });

  it('describes schemas with defaults, required variables, or no parameters', () => {
    expect(acceptsVariablesSchema(variablesSchema)).toBe(true);
    expect(
      acceptsVariablesSchema({
        ...variablesSchema,
        properties: { minimum_age: { type: 'integer', minimum: 19 } },
        required: ['minimum_age'],
      }),
    ).toBe(true);
    expect(acceptsVariablesSchema({ ...variablesSchema, properties: {} })).toBe(
      true,
    );
  });

  it('rejects open variables schemas and unsupported schema keywords', () => {
    expect(
      acceptsVariablesSchema({
        ...variablesSchema,
        additionalProperties: true,
      }),
    ).toBe(false);
    expect(
      acceptsVariablesSchema({ ...variablesSchema, patternProperties: {} }),
    ).toBe(false);
  });
});

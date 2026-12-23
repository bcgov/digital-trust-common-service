import { BadRequestException } from '@nestjs/common';

import { parseAnonCredsQuery, validateAnonCredsQuery } from './anoncreds-query';

type DottedResult =
  | { valid: true; value: unknown }
  | { valid: false; issues: { path: string; message: string }[] };

describe('parseAnonCredsQuery', () => {
  const query = {
    credentials: [
      {
        id: 'person',
        format: 'anoncreds',
        meta: { schema_id_values: ['Th7MpTaRZVRYnPiabds81Y:2:Person:1.0'] },
        trusted_authorities: [
          {
            type: 'did',
            values: ['did:indy:bcovrin:test:Th7MpTaRZVRYnPiabds81Y'],
          },
        ],
        claims: [{ id: 'given_name', path: ['given_name'] }],
      },
    ],
  };

  const credential = query.credentials[0];
  const predicate = {
    id: 'adult',
    credential: 'person',
    path: ['birthdate_dateint'],
    op: '<=',
    value: '{{dateint (years_before @today 19)}}',
  };
  const withCredential = (overrides: object): unknown => ({
    query: { credentials: [{ ...credential, ...overrides }] },
  });
  const withPredicate = (overrides: object): unknown => ({
    query,
    predicates: [{ ...predicate, ...overrides }],
  });
  // Issue paths are arrays; dotted strings keep the tables below readable.
  const parse = (input: unknown): DottedResult => {
    const result = parseAnonCredsQuery(input);
    return result.valid
      ? result
      : {
          valid: false,
          issues: result.issues.map((issue) => ({
            ...issue,
            path: issue.path.join('.'),
          })),
        };
  };

  it('accepts an anoncreds query with service-defined trusted authorities', () => {
    expect(parse({ query })).toEqual({
      valid: true,
      value: { query },
    });
  });

  it('reports issue paths as segments, with an unknown property on the path', () => {
    expect(parseAnonCredsQuery(withCredential({ multiple: true }))).toEqual({
      valid: false,
      issues: [
        {
          path: ['query', 'credentials', 0, 'multiple'],
          message: 'Unknown property',
        },
      ],
    });
  });

  it('throws a 400 listing every issue, or returns the validated query', () => {
    const input = {
      query,
      predicates: [{ ...predicate, credential: 'employee' }],
      credential_sets: [],
      extra: true,
    };

    expect(validateAnonCredsQuery({ query })).toEqual({ query });
    expect(() => validateAnonCredsQuery(input)).toThrow(BadRequestException);
    expect(
      (() => {
        try {
          return validateAnonCredsQuery(input);
        } catch (error) {
          return (error as BadRequestException).getResponse();
        }
      })(),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'AnonCreds query failed validation',
      details: [
        { path: ['credential_sets'], message: 'Unknown property' },
        { path: ['extra'], message: 'Unknown property' },
      ],
    });
  });

  it('rejects an unknown property that the library would strip', () => {
    const result = parse(withCredential({ multiple: true }));

    expect(result).toEqual({
      valid: false,
      issues: [
        { path: 'query.credentials.0.multiple', message: 'Unknown property' },
      ],
    });
  });

  it('rejects an unknown property beside the query', () => {
    expect(parse({ query, credential_sets: [] })).toEqual({
      valid: false,
      issues: [{ path: 'credential_sets', message: 'Unknown property' }],
    });
  });

  it.each([
    [
      'value matching',
      { id: 'given_name', path: ['given_name'], values: ['Alice'] },
      'query.credentials.0.claims.0.values',
      'Unknown property',
    ],
    [
      'an unknown property',
      { id: 'given_name', path: ['given_name'], intent_to_retain: true },
      'query.credentials.0.claims.0.intent_to_retain',
      'Unknown property',
    ],
    [
      'a multi-segment path',
      { id: 'street', path: ['address', 'street'] },
      'query.credentials.0.claims.0.path',
      'single attribute name',
    ],
    [
      'an empty path',
      { id: 'given_name', path: [] },
      'query.credentials.0.claims.0.path',
      'single attribute name',
    ],
    [
      'a non-string path segment',
      { id: 'first', path: [0] },
      'query.credentials.0.claims.0.path.0',
      'expected string',
    ],
    [
      'a missing id',
      { path: ['given_name'] },
      'query.credentials.0.claims.0.id',
      'expected string',
    ],
  ])('rejects a claim with %s', (_label, claim, path, message) => {
    const result = parse(withCredential({ claims: [claim] }));

    expect(result).toEqual({
      valid: false,
      issues: [{ path, message: expect.stringContaining(message) as string }],
    });
  });

  it('still applies the library id rule', () => {
    const result = parse(withCredential({ id: 'not valid!' }));

    expect(result).toEqual({
      valid: false,
      issues: [
        {
          path: 'query.credentials.0.id',
          message: expect.any(String) as string,
        },
      ],
    });
  });

  it.each([19, -2147483648, 2147483647, predicate.value])(
    'accepts a predicate with value %p',
    (value) => {
      const input = withPredicate({ value });

      expect(parse(input)).toEqual({ valid: true, value: input });
    },
  );

  it.each([
    ['a value above int32', { value: 2147483648 }, 'value', '32-bit integer'],
    ['a fractional value', { value: 19.5 }, 'value', '32-bit integer'],
    ['a numeric string value', { value: '19' }, 'value', '32-bit integer'],
    ['text around a template', { value: 'age {{x}}' }, 'value', 'single'],
    ['two templates', { value: '{{a}}{{b}}' }, 'value', 'single'],
    ['an unsupported operator', { op: '==' }, 'op', 'expected one of'],
    [
      'a multi-segment path',
      { path: ['address', 'age'] },
      'path',
      'single attribute name',
    ],
    [
      'an invalid credential id',
      { credential: 'not valid!' },
      'credential',
      '',
    ],
  ])('rejects a predicate with %s', (_label, overrides, field, message) => {
    expect(parse(withPredicate(overrides))).toEqual({
      valid: false,
      issues: [
        {
          path: `predicates.0.${field}`,
          message: expect.stringContaining(message) as string,
        },
      ],
    });
  });

  it('rejects an unknown predicate property and an empty predicates list', () => {
    expect(parse(withPredicate({ restrictions: [] }))).toEqual({
      valid: false,
      issues: [
        { path: 'predicates.0.restrictions', message: 'Unknown property' },
      ],
    });
    expect(parse({ query, predicates: [] })).toEqual({
      valid: false,
      issues: [{ path: 'predicates', message: expect.any(String) as string }],
    });
  });

  describe('rules across the query', () => {
    const claim = (id: string, name: string): object => ({ id, path: [name] });
    const issuePaths = (input: unknown): string[] => {
      const result = parse(input);
      return result.valid ? [] : result.issues.map((issue) => issue.path);
    };

    it('reports every id used more than once in the same list', () => {
      const input = {
        query: {
          credentials: [
            {
              ...credential,
              claims: [claim('name', 'given_name'), claim('name', 'surname')],
            },
            credential,
          ],
        },
        predicates: [predicate, { ...predicate, op: '>' }],
      };

      expect(issuePaths(input)).toEqual([
        'query.credentials.1.id',
        'predicates.1.id',
        'query.credentials.0.claims.1.id',
      ]);
    });

    it('reports mixed cross-query issues in their existing order', () => {
      const input = {
        query: {
          credentials: [
            {
              ...credential,
              claims: [claim('name', 'Given Name'), claim('name', 'givenname')],
            },
            credential,
            { ...credential, id: 'empty', claims: undefined },
          ],
        },
        predicates: [
          { ...predicate, path: ['Given Name'] },
          { ...predicate, credential: 'missing' },
        ],
      };

      expect(parseAnonCredsQuery(input)).toEqual({
        valid: false,
        issues: [
          {
            path: ['query', 'credentials', 1, 'id'],
            message: "The id 'person' is used more than once",
          },
          {
            path: ['predicates', 1, 'id'],
            message: "The id 'adult' is used more than once",
          },
          {
            path: ['predicates', 1, 'credential'],
            message: "No credential query has the id 'missing'",
          },
          {
            path: ['query', 'credentials', 0, 'claims', 1, 'id'],
            message: "The id 'name' is used more than once",
          },
          {
            path: ['query', 'credentials', 0, 'claims', 1, 'path'],
            message:
              "'givenname' and 'Given Name' are the same attribute to AnonCreds, which ignores case and spaces in names",
          },
          {
            path: ['query', 'credentials', 2],
            message: 'A credential query needs at least one claim or predicate',
          },
        ],
      });
    });

    it('rejects a predicate for a credential query that does not exist', () => {
      expect(parse(withPredicate({ credential: 'employee' }))).toEqual({
        valid: false,
        issues: [
          {
            path: 'predicates.0.credential',
            message: "No credential query has the id 'employee'",
          },
        ],
      });
    });

    it('rejects a credential query with neither claims nor predicates', () => {
      expect(issuePaths(withCredential({ claims: undefined }))).toEqual([
        'query.credentials.0',
      ]);
    });

    it('accepts a credential query that only has predicates', () => {
      const input = {
        query: { credentials: [{ ...credential, claims: undefined }] },
        predicates: [predicate],
      };

      expect(parse(input).valid).toBe(true);
    });

    it.each([
      [
        'two claims',
        [claim('a', 'Given Name'), claim('b', 'givenname')],
        'given_name',
        'query.credentials.0.claims.1.path',
      ],
      [
        'a claim and a predicate',
        [claim('a', 'age')],
        'Age',
        'predicates.0.path',
      ],
    ])(
      'rejects %s whose names differ only by case or spaces',
      (_label, claims, predicateAttribute, path) => {
        const input = {
          query: { credentials: [{ ...credential, claims }] },
          predicates: [{ ...predicate, path: [predicateAttribute] }],
        };

        expect(issuePaths(input)).toEqual([path]);
      },
    );

    it('allows one spelling to be reused, and other spellings in other credential queries', () => {
      const input = {
        query: {
          credentials: [
            { ...credential, claims: [claim('age', 'age')] },
            { ...credential, id: 'employee', claims: [claim('age', 'Age')] },
          ],
        },
        predicates: [
          { ...predicate, id: 'min', path: ['age'], op: '>=', value: 19 },
          { ...predicate, id: 'max', path: ['age'], op: '<=', value: 65 },
        ],
      };

      expect(parse(input).valid).toBe(true);
    });
  });
});

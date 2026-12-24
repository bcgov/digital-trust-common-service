import { BadRequestException } from '@nestjs/common';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

import {
  deriveVariablesSchema,
  validateVerificationVariables,
  type VerificationVariablesSchema,
} from './verification-parameters';

function responseFor(input: unknown): unknown {
  try {
    deriveVariablesSchema(input);
  } catch (error) {
    if (error instanceof BadRequestException) return error.getResponse();
    throw error;
  }
  throw new Error('Expected invalid parameters');
}

describe('deriveVariablesSchema', () => {
  it('derives a closed schema with exactly the parameters without defaults required', () => {
    const parameters = {
      minimum_age: { type: 'integer', minimum: 19, maximum: 100 },
      count: { type: 'integer', default: 0 },
      enabled: { type: 'boolean', default: false },
      label: { type: 'string', default: '' },
      date: { type: 'string', format: 'date', enum: ['2024-02-29'] },
      ratio: { type: 'number', minimum: 0, maximum: 1, default: 0.5 },
    };

    const schema = deriveVariablesSchema(parameters);

    expect(schema).toEqual({
      type: 'object',
      properties: parameters,
      required: ['minimum_age', 'date'],
      additionalProperties: false,
    });
    expect(schema.properties).not.toBe(parameters);
    expect(schema.properties.date).not.toBe(parameters.date);
    expect(schema.properties.date.enum).not.toBe(parameters.date.enum);
  });

  it.each([undefined, {}])(
    'supports a profile without parameters (%p)',
    (parameters) => {
      expect(deriveVariablesSchema(parameters)).toEqual({
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      });
    },
  );

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'parameters'],
    ['a missing type', { age: {} }],
    ['a schema reference', { age: { type: 'integer', $ref: '#/other' } }],
    ['a non-finite minimum', { age: { type: 'number', minimum: Infinity } }],
    ['a non-finite default', { age: { type: 'number', default: NaN } }],
    ['a non-finite enum', { age: { type: 'number', enum: [Infinity] } }],
    [
      'a fractional integer default',
      { age: { type: 'integer', default: 19.5 } },
    ],
    ['an undefined default', { age: { type: 'integer', default: undefined } }],
    ['an undefined bound', { age: { type: 'integer', minimum: undefined } }],
  ])('rejects %s', (_label, input) => {
    expect(() => deriveVariablesSchema(input)).toThrow(BadRequestException);
  });

  it.each([
    [
      'reversed bounds',
      { type: 'number', minimum: 21, maximum: 19 },
      ['maximum'],
    ],
    [
      'bounds containing no integers',
      { type: 'integer', minimum: 19.1, maximum: 19.9 },
      [],
    ],
    [
      'a default below the minimum',
      { type: 'integer', minimum: 19, default: 18 },
      ['default'],
    ],
    [
      'a default above the maximum',
      { type: 'number', maximum: 19, default: 20 },
      ['default'],
    ],
    [
      'a default outside the enum',
      { type: 'integer', enum: [19, 21], default: 20 },
      ['default'],
    ],
    [
      'an enum value outside the bounds',
      { type: 'integer', minimum: 19, enum: [19, 18] },
      ['enum', 1],
    ],
    [
      'an impossible calendar date',
      { type: 'string', format: 'date', default: '2023-02-29' },
      ['default'],
    ],
    [
      'an invalid date enum value',
      { type: 'string', format: 'date', enum: ['2024-02-29', '2024-02-30'] },
      ['enum', 1],
    ],
    [
      'a timestamp without a timezone',
      { type: 'string', format: 'date-time', default: '2026-12-21T11:00:00' },
      ['default'],
    ],
  ])('rejects %s at the declaration path', (_label, parameter, suffix) => {
    expect(responseFor({ value: parameter })).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification parameters failed validation',
      details: expect.arrayContaining([
        {
          path: ['parameters', 'value', ...suffix],
          message: expect.any(String),
        },
      ]),
    });
  });

  it('reports all malformed declaration paths without echoing supplied defaults', () => {
    expect(
      responseFor({
        Age: { type: 'integer' },
        count: { type: 'integer', default: 'private-value' },
        date: { type: 'string', unsupported: true },
      }),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification parameters failed validation',
      details: [
        {
          path: ['parameters', 'Age'],
          message: expect.any(String),
        },
        {
          path: ['parameters', 'count', 'default'],
          message: 'must be integer',
        },
        {
          path: ['parameters', 'date', 'unsupported'],
          message: 'must NOT have additional properties',
        },
      ],
    });
  });

  it('reports invalid defaults and enum members across parameters together', () => {
    expect(
      responseFor({
        age: { type: 'integer', minimum: 19, default: 18 },
        date: {
          type: 'string',
          format: 'date',
          enum: ['invalid', 'also-invalid'],
        },
      }),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification parameters failed validation',
      details: [
        {
          path: ['parameters', 'age', 'default'],
          message: 'must be >= 19',
        },
        {
          path: ['parameters', 'date', 'enum', 0],
          message: 'must match format "date"',
        },
        {
          path: ['parameters', 'date', 'enum', 1],
          message: 'must match format "date"',
        },
      ],
    });
  });

  it('applies helper date restrictions to defaults and enum members', () => {
    expect(
      responseFor({
        date: { type: 'string', format: 'date', default: '0000-01-01' },
        instant: {
          type: 'string',
          format: 'date-time',
          enum: ['2026-12-21T11:00:00Z', '2026-12-21 11:00:00+0100'],
        },
      }),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification parameters failed validation',
      details: [
        {
          path: ['parameters', 'date', 'default'],
          message: 'must match format "date"',
        },
        {
          path: ['parameters', 'instant', 'enum', 1],
          message: 'must match format "date-time"',
        },
      ],
    });
  });

  it('uses numeric path segments for incorrectly typed enum members', () => {
    expect(responseFor({ age: { type: 'integer', enum: [19, '21'] } })).toEqual(
      {
        code: 'BAD_REQUEST',
        message: 'Verification parameters failed validation',
        details: [
          {
            path: ['parameters', 'age', 'enum', 1],
            message: 'must be integer',
          },
        ],
      },
    );
  });

  it('derives an executable strict schema without applying defaults to its input', () => {
    const schema = deriveVariablesSchema({
      minimum_age: { type: 'integer', minimum: 19, maximum: 100 },
      date: { type: 'string', format: 'date', default: '2024-02-29' },
    });
    const ajv = new Ajv({ strict: true, allErrors: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    const input = { minimum_age: 21 };

    expect(validate(input)).toBe(true);
    expect(input).toEqual({ minimum_age: 21 });
    expect(validate({})).toBe(false);
    expect(validate({ minimum_age: 18 })).toBe(false);
    expect(validate({ minimum_age: '21' })).toBe(false);
    expect(validate({ minimum_age: 21, unexpected: true })).toBe(false);
    expect(validate({ minimum_age: 21, date: '2023-02-29' })).toBe(false);
  });
});

describe('validateVerificationVariables', () => {
  const schema = deriveVariablesSchema({
    minimum_age: { type: 'integer', minimum: 19, maximum: 100, default: 19 },
    enabled: { type: 'boolean', default: false },
    count: { type: 'integer', default: 0 },
    label: { type: 'string', default: '' },
    region: { type: 'string', enum: ['bc', 'ab'], default: 'bc' },
  });
  const invalidResponse = (
    variables: unknown,
    variablesSchema: VerificationVariablesSchema = schema,
  ): unknown => {
    try {
      validateVerificationVariables(variablesSchema, variables);
    } catch (error) {
      if (error instanceof BadRequestException) return error.getResponse();
      throw error;
    }
    throw new Error('Expected invalid variables');
  };

  it('reuses compiled validators for equivalent schemas while validating each input', () => {
    const variablesSchema = deriveVariablesSchema({
      cache_reuse_test: { type: 'integer', minimum: 10 },
    });
    const compile = jest.spyOn(Ajv.prototype, 'compile');
    try {
      expect(
        validateVerificationVariables(variablesSchema, {
          cache_reuse_test: 10,
        }),
      ).toEqual({ cache_reuse_test: 10 });
      expect(() =>
        validateVerificationVariables(structuredClone(variablesSchema), {
          cache_reuse_test: 9,
          unexpected: true,
        }),
      ).toThrow(BadRequestException);
      expect(
        validateVerificationVariables(variablesSchema, {
          cache_reuse_test: 11,
        }),
      ).toEqual({ cache_reuse_test: 11 });
      expect(compile).toHaveBeenCalledTimes(1);
    } finally {
      compile.mockRestore();
    }
  });

  it('does not reuse validators when a schema constraint changes', () => {
    const variablesSchema = deriveVariablesSchema({
      cache_constraint_test: { type: 'integer', minimum: 10 },
    });
    const compile = jest.spyOn(Ajv.prototype, 'compile');
    try {
      validateVerificationVariables(variablesSchema, {
        cache_constraint_test: 10,
      });
      variablesSchema.properties.cache_constraint_test = {
        type: 'integer',
        minimum: 20,
      };
      expect(() =>
        validateVerificationVariables(variablesSchema, {
          cache_constraint_test: 10,
        }),
      ).toThrow(BadRequestException);
      expect(
        validateVerificationVariables(variablesSchema, {
          cache_constraint_test: 20,
        }),
      ).toEqual({ cache_constraint_test: 20 });
      expect(compile).toHaveBeenCalledTimes(2);
    } finally {
      compile.mockRestore();
    }
  });

  it('keeps cached constraints independent of later mutations to the source schema', () => {
    const variablesSchema = deriveVariablesSchema({
      cache_enum_test: {
        type: 'integer',
        enum: Array.from({ length: 201 }, (_, index) => index),
      },
    });
    const originalSchema = structuredClone(variablesSchema);
    validateVerificationVariables(variablesSchema, { cache_enum_test: 0 });

    const parameter = variablesSchema.properties.cache_enum_test;
    if (parameter.type !== 'integer' || parameter.enum === undefined) {
      throw new Error('Expected an integer enum');
    }
    parameter.enum[0] = 999;

    expect(
      validateVerificationVariables(originalSchema, { cache_enum_test: 0 }),
    ).toEqual({ cache_enum_test: 0 });
    expect(() =>
      validateVerificationVariables(originalSchema, { cache_enum_test: 999 }),
    ).toThrow(BadRequestException);
    expect(
      validateVerificationVariables(variablesSchema, { cache_enum_test: 999 }),
    ).toEqual({ cache_enum_test: 999 });
  });

  it('bounds compiled validator retention and evicts the least recently used schema', () => {
    const schemas = Array.from({ length: 129 }, (_, index) =>
      deriveVariablesSchema({
        cache_eviction_test: { type: 'integer', minimum: index },
      }),
    );
    const compile = jest.spyOn(Ajv.prototype, 'compile');
    try {
      for (const variablesSchema of schemas.slice(0, 128)) {
        validateVerificationVariables(variablesSchema, {
          cache_eviction_test: 128,
        });
      }
      validateVerificationVariables(schemas[0], { cache_eviction_test: 128 });
      validateVerificationVariables(schemas[128], {
        cache_eviction_test: 128,
      });
      validateVerificationVariables(schemas[0], { cache_eviction_test: 128 });
      expect(compile).toHaveBeenCalledTimes(129);
      validateVerificationVariables(schemas[1], { cache_eviction_test: 128 });
      expect(compile).toHaveBeenCalledTimes(130);
    } finally {
      compile.mockRestore();
    }
  });

  it('resolves defaults without changing the variables or published schema', () => {
    const variables = Object.freeze({ minimum_age: 21, enabled: true });
    const originalSchema = structuredClone(schema);

    expect(validateVerificationVariables(schema, variables)).toEqual({
      minimum_age: 21,
      enabled: true,
      count: 0,
      label: '',
      region: 'bc',
    });
    expect(variables).toEqual({ minimum_age: 21, enabled: true });
    expect(schema).toEqual(originalSchema);
    expect(validateVerificationVariables(schema, variables)).not.toBe(
      variables,
    );
    expect(validateVerificationVariables(schema, undefined)).toEqual({
      minimum_age: 19,
      enabled: false,
      count: 0,
      label: '',
      region: 'bc',
    });
  });

  it('aggregates missing, unknown, mistyped, and invalid-format variables in one 400', () => {
    const variablesSchema = deriveVariablesSchema({
      request_id: { type: 'string' },
      purpose: { type: 'string' },
      minimum_age: { type: 'integer', minimum: 19 },
      birth_date: { type: 'string', format: 'date' },
    });
    const response = invalidResponse(
      {
        minimum_age: 'private-value',
        birth_date: '2023-02-29',
        unexpected: 'another-private-value',
      },
      variablesSchema,
    );

    expect(response).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification variables failed validation',
      details: [
        {
          path: ['variables', 'request_id'],
          message: "must have required property 'request_id'",
        },
        {
          path: ['variables', 'purpose'],
          message: "must have required property 'purpose'",
        },
        {
          path: ['variables', 'unexpected'],
          message: 'must NOT have additional properties',
        },
        {
          path: ['variables', 'minimum_age'],
          message: 'must be integer',
        },
        {
          path: ['variables', 'birth_date'],
          message: 'must match format "date"',
        },
      ],
    });
    expect(JSON.stringify(response)).not.toContain('private-value');
  });

  it('keeps supplied false, zero, and empty strings instead of replacing them', () => {
    const variablesSchema = deriveVariablesSchema({
      enabled: { type: 'boolean', default: true },
      count: { type: 'integer', default: 1 },
      label: { type: 'string', default: 'fallback' },
    });
    const variables = { enabled: false, count: 0, label: '' };
    expect(validateVerificationVariables(variablesSchema, variables)).toEqual(
      variables,
    );
  });

  it.each([
    { minimum_age: '21' },
    { minimum_age: 18 },
    { minimum_age: 101 },
    { minimum_age: 19.5 },
    { minimum_age: NaN },
    { minimum_age: Infinity },
    { minimum_age: null },
    { minimum_age: undefined },
    { enabled: 'false' },
    { enabled: null },
    { label: 19 },
    { label: {} },
    { label: [] },
    { region: 'other' },
  ])('does not coerce, replace, or default invalid values %p', (variables) => {
    expect(() => validateVerificationVariables(schema, variables)).toThrow(
      BadRequestException,
    );
  });

  it.each([null, [], 'variables', 19, false])(
    'rejects a non-object variables input %p',
    (variables) => {
      expect(invalidResponse(variables)).toEqual({
        code: 'BAD_REQUEST',
        message: 'Verification variables failed validation',
        details: [{ path: ['variables'], message: 'Expected an object' }],
      });
    },
  );

  it('allows only empty or omitted variables when no parameters are declared', () => {
    const empty = deriveVariablesSchema(undefined);
    expect(validateVerificationVariables(empty, undefined)).toEqual({});
    expect(validateVerificationVariables(empty, {})).toEqual({});
    expect(() => validateVerificationVariables(empty, { extra: 19 })).toThrow(
      BadRequestException,
    );
  });

  it('rejects system-data overrides together without changing their values', () => {
    expect(
      invalidResponse({ '@now': 'custom-now', '@today': 'custom-today' }),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification variables failed validation',
      details: [
        {
          path: ['variables', '@now'],
          message: 'must NOT have additional properties',
        },
        {
          path: ['variables', '@today'],
          message: 'must NOT have additional properties',
        },
      ],
    });
  });

  it('leaves template syntax in ordinary variables literal', () => {
    const variablesSchema = deriveVariablesSchema({
      now: { type: 'string' },
      today: { type: 'string' },
    });
    const variables = {
      now: '{{dateint @now}}',
      today: '{{dateint (years_before @today 19)}}',
    };
    expect(validateVerificationVariables(variablesSchema, variables)).toEqual(
      variables,
    );
  });

  it('does not use inherited values to satisfy required variables', () => {
    const variablesSchema = deriveVariablesSchema({
      minimum_age: { type: 'integer' },
    });
    expect(() =>
      validateVerificationVariables(
        variablesSchema,
        Object.create({ minimum_age: 21 }),
      ),
    ).toThrow(BadRequestException);
  });

  it('handles a parameter named constructor as an own scalar property', () => {
    const variablesSchema = deriveVariablesSchema({
      constructor: { type: 'integer', default: 0 },
    });
    expect(validateVerificationVariables(variablesSchema, {})).toEqual({
      constructor: 0,
    });
    expect(
      validateVerificationVariables(variablesSchema, { constructor: 21 }),
    ).toEqual({ constructor: 21 });
  });

  it('checks date/time formats and fractional number parameters without coercion', () => {
    const variablesSchema = deriveVariablesSchema({
      instant: { type: 'string', format: 'date-time' },
      ratio: { type: 'number', minimum: 0, maximum: 1 },
    });
    const variables = { instant: '2026-12-21T12:00:00-07:00', ratio: 0.5 };
    expect(validateVerificationVariables(variablesSchema, variables)).toEqual(
      variables,
    );
    expect(() =>
      validateVerificationVariables(variablesSchema, {
        ...variables,
        instant: '2026-12-21T12:00:00',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateVerificationVariables(variablesSchema, {
        ...variables,
        ratio: '0.5',
      }),
    ).toThrow(BadRequestException);
  });

  it.each([
    ['date', '0001-01-01'],
    ['date', '2024-02-29'],
    ['date', '9999-12-31'],
    ['date-time', '2026-12-21T11:00:00Z'],
    ['date-time', '2026-12-21T11:00:00.123-08:00'],
    ['date-time', '0001-01-02T00:00:00Z'],
    ['date-time', '9999-12-31T23:59:59Z'],
  ])('accepts supported %s value %s', (format, value) => {
    const variablesSchema = deriveVariablesSchema({
      value: { type: 'string', format, default: value, enum: [value] },
    });
    expect(validateVerificationVariables(variablesSchema, { value })).toEqual({
      value,
    });
  });

  it.each([
    ['date', '0000-01-01'],
    ['date', '2026-12-21T11:00:00Z'],
    ['date-time', '2026-12-21'],
    ['date-time', '2026-12-21 11:00:00+01:00'],
    ['date-time', '2026-12-21T11:00:00+0100'],
    ['date-time', '2026-12-21T11:00:00+01'],
    ['date-time', '2016-12-31T23:59:60Z'],
    ['date-time', '0000-01-01T12:00:00Z'],
    ['date-time', '0001-01-01T00:00:00Z'],
    ['date-time', '9999-12-31T23:59:59-23:59'],
  ])(
    'rejects unsupported %s value %s at the variable path',
    (format, value) => {
      const variablesSchema = deriveVariablesSchema({
        value: { type: 'string', format },
      });
      expect(invalidResponse({ value }, variablesSchema)).toEqual({
        code: 'BAD_REQUEST',
        message: 'Verification variables failed validation',
        details: [
          {
            path: ['variables', 'value'],
            message: `must match format "${format}"`,
          },
        ],
      });
    },
  );
});

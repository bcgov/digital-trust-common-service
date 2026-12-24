import { isRecord } from '@app/common/is-record';
import { BadRequestException } from '@nestjs/common';
import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

import { isVerificationDate } from './verification-template.helpers';

interface ScalarParameter<T> {
  enum?: T[];
  default?: T;
  description?: string;
}

export type VerificationParameter =
  | (ScalarParameter<number> & {
      type: 'integer' | 'number';
      minimum?: number;
      maximum?: number;
    })
  | (ScalarParameter<string> & {
      type: 'string';
      format?: 'date' | 'date-time';
    })
  | (ScalarParameter<boolean> & { type: 'boolean' });

export type VerificationParameters = Record<string, VerificationParameter>;

export type VerificationVariables = Record<string, string | number | boolean>;

export interface VerificationVariablesSchema {
  type: 'object';
  properties: VerificationParameters;
  required: string[];
  additionalProperties: false;
}

type ValidationIssue = { path: (string | number)[]; message: string };

// Unlike $, the end assertion also rejects a final newline.
const PARAMETER_NAME_PATTERN = '^[a-z][a-z0-9_]{0,63}(?![\\s\\S])';
const MAX_PARAMETERS = 64;
const MAX_VARIABLE_VALIDATORS = 128;

const ajv = new Ajv({
  allErrors: true,
  strict: true,
  discriminator: true,
  ownProperties: true,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
});
addFormats(ajv);
ajv.addFormat('date', (value: string) => isVerificationDate(value, 'date'));
ajv.addFormat('date-time', (value: string) =>
  isVerificationDate(value, 'date-time'),
);

const variableValidators = new Map<
  string,
  ValidateFunction<VerificationVariables>
>();

const validateDeclarations = ajv.compile<VerificationParameters>({
  type: 'object',
  maxProperties: MAX_PARAMETERS,
  propertyNames: { type: 'string', pattern: PARAMETER_NAME_PATTERN },
  additionalProperties: {
    type: 'object',
    discriminator: { propertyName: 'type' },
    oneOf: ['integer', 'number', 'string', 'boolean'].map((type) => ({
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        type: { const: type },
        enum: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: { type },
        },
        default: { type },
        description: { type: 'string' },
        ...(type === 'integer' || type === 'number'
          ? {
              minimum: { type: 'number' },
              maximum: { type: 'number' },
            }
          : {}),
        ...(type === 'string'
          ? { format: { type: 'string', enum: ['date', 'date-time'] } }
          : {}),
      },
    })),
  },
});

function issuesFromAjv(
  errors: ErrorObject[] | null | undefined,
  prefix: (string | number)[],
): ValidationIssue[] {
  return (errors ?? [])
    .filter((error) => error.keyword !== 'propertyNames')
    .map((error) => {
      const segments = error.instancePath
        .split('/')
        .slice(1)
        .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
      const path: (string | number)[] = segments.map((part, index) =>
        index === 2 && segments[1] === 'enum' ? Number(part) : part,
      );
      if (error.propertyName !== undefined) path.push(error.propertyName);
      for (const key of ['missingProperty', 'additionalProperty', 'tag']) {
        const property: unknown = error.params[key];
        if (typeof property === 'string') path.push(property);
      }
      return {
        path: [...prefix, ...path],
        message: error.message ?? 'is invalid',
      };
    });
}

function fail(
  issues: ValidationIssue[],
  message = 'Verification parameters failed validation',
): never {
  throw new BadRequestException({
    code: 'BAD_REQUEST',
    message,
    details: issues,
  });
}

function validateNumericBounds(
  parameter: VerificationParameter,
  path: (string | number)[],
  issues: ValidationIssue[],
): void {
  if (
    (parameter.type !== 'integer' && parameter.type !== 'number') ||
    parameter.minimum === undefined ||
    parameter.maximum === undefined
  ) {
    return;
  }
  if (parameter.minimum > parameter.maximum) {
    issues.push({
      path: [...path, 'maximum'],
      message: 'must be greater than or equal to minimum',
    });
    return;
  }
  if (
    parameter.type === 'integer' &&
    Math.ceil(parameter.minimum) > Math.floor(parameter.maximum)
  ) {
    issues.push({
      path,
      message: 'Bounds must allow at least one integer',
    });
  }
}

function collectUndefinedFieldIssues(
  value: object,
  path: (string | number)[],
): ValidationIssue[] {
  return Object.entries(value)
    .filter(([, field]) => field === undefined)
    .map(([key]) => ({
      path: [...path, key],
      message: 'must not be undefined',
    }));
}

function collectParameterValueIssues(
  parameter: VerificationParameter,
  path: (string | number)[],
  issues: ValidationIssue[],
): void {
  const validateValue = ajv.compile(parameter);
  ajv.removeSchema(parameter);
  if (
    Object.hasOwn(parameter, 'default') &&
    !validateValue(parameter.default)
  ) {
    issues.push(...issuesFromAjv(validateValue.errors, [...path, 'default']));
  }
  parameter.enum?.forEach((value, index) => {
    if (!validateValue(value)) {
      issues.push(
        ...issuesFromAjv(validateValue.errors, [...path, 'enum', index]),
      );
    }
  });
}

function collectParameterIssues(
  name: string,
  parameter: VerificationParameter,
): ValidationIssue[] {
  const path = ['parameters', name];
  const undefinedIssues = collectUndefinedFieldIssues(parameter, path);
  if (undefinedIssues.length > 0) return undefinedIssues;

  const issues: ValidationIssue[] = [];
  validateNumericBounds(parameter, path, issues);
  collectParameterValueIssues(parameter, path, issues);
  return issues;
}

export function deriveVariablesSchema(
  input: unknown,
): VerificationVariablesSchema {
  const parameters = input === undefined ? {} : input;
  if (!validateDeclarations(parameters)) {
    fail(issuesFromAjv(validateDeclarations.errors, ['parameters']));
  }

  const issues: ValidationIssue[] = [];
  for (const [name, parameter] of Object.entries(parameters)) {
    issues.push(...collectParameterIssues(name, parameter));
  }
  if (issues.length > 0) fail(issues);

  return {
    type: 'object',
    properties: structuredClone(parameters),
    required: Object.entries(parameters)
      .filter(([, parameter]) => !Object.hasOwn(parameter, 'default'))
      .map(([name]) => name),
    additionalProperties: false,
  };
}

function getVariableValidator(
  schema: VerificationVariablesSchema,
): ValidateFunction<VerificationVariables> {
  const key = JSON.stringify(schema);
  let validate = variableValidators.get(key);
  if (validate === undefined) {
    const compiledSchema = structuredClone(schema);
    validate = ajv.compile<VerificationVariables>(compiledSchema);
    // Keep Ajv's own object-identity cache from retaining evicted schemas.
    ajv.removeSchema(compiledSchema);
    if (variableValidators.size >= MAX_VARIABLE_VALIDATORS) {
      const oldest = variableValidators.keys().next();
      if (!oldest.done) variableValidators.delete(oldest.value);
    }
  } else {
    variableValidators.delete(key);
  }
  variableValidators.set(key, validate);
  return validate;
}

export function validateVerificationVariables(
  schema: VerificationVariablesSchema,
  input: unknown,
): VerificationVariables {
  const variables = input === undefined ? {} : input;
  const message = 'Verification variables failed validation';
  if (!isRecord(variables)) {
    fail([{ path: ['variables'], message: 'Expected an object' }], message);
  }

  const defaults = Object.fromEntries(
    Object.entries(schema.properties)
      .filter(([, parameter]) => Object.hasOwn(parameter, 'default'))
      .map(([name, parameter]) => [name, parameter.default]),
  );
  const resolved = { ...defaults, ...variables };
  const undefinedIssues = Object.entries(resolved)
    .filter(
      ([name, value]) =>
        value === undefined &&
        Object.hasOwn(schema.properties, name) &&
        !schema.required.includes(name),
    )
    .map(([name]) => ({
      path: ['variables', name],
      message: `must be ${schema.properties[name].type}`,
    }));

  const validate = getVariableValidator(schema);
  if (!validate(resolved)) {
    fail(
      [...issuesFromAjv(validate.errors, ['variables']), ...undefinedIssues],
      message,
    );
  }
  if (undefinedIssues.length > 0) fail(undefinedIssues, message);
  return resolved;
}

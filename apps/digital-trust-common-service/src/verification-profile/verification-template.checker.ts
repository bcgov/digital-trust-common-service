import { isRecord } from '@app/common/is-record';
import { BadRequestException } from '@nestjs/common';
import Handlebars from 'handlebars';

import {
  deriveVariablesSchema,
  type VerificationParameter,
  type VerificationParameters,
  type VerificationVariablesSchema,
} from './verification-parameters';
import {
  createVerificationHandlebars,
  predicateInt32,
  VERIFICATION_TEMPLATE_OPTIONS,
  VerificationTemplateError,
  type VerificationTimeContext,
} from './verification-template.helpers';

export type CheckedVerificationTemplate =
  | {
      kind: 'literal';
      predicateIndex: number;
      source: string;
      literalValue: number;
    }
  | {
      kind: 'template';
      predicateIndex: number;
      source: string;
    };

export interface CheckedVerificationTemplates {
  variablesSchema: VerificationVariablesSchema;
  templates: CheckedVerificationTemplate[];
}

type Issue = { path: (string | number)[]; message: string };
type ExpressionType =
  | { kind: 'integer' | 'number'; minimum?: number }
  | { kind: 'date' | 'string' | 'boolean' };
type Call = hbs.AST.MustacheStatement | hbs.AST.SubExpression;
type HelperCall = Call & {
  path: hbs.AST.PathExpression & {
    original: 'dateint' | 'years_before';
  };
};

const engine = createVerificationHandlebars();
const forbiddenHelpers = new Set([
  'helperMissing',
  'blockHelperMissing',
  'each',
  'if',
  'unless',
  'with',
  'log',
  'lookup',
]);

function isPath(node: hbs.AST.Node): node is hbs.AST.PathExpression {
  return node.type === 'PathExpression';
}

function isNumber(node: hbs.AST.Node): node is hbs.AST.NumberLiteral {
  return node.type === 'NumberLiteral';
}

function isCall(node: hbs.AST.Node): node is Call {
  return node.type === 'MustacheStatement' || node.type === 'SubExpression';
}

function isHelperCall(node: Call): node is HelperCall {
  return (
    isPath(node.path) &&
    (node.path.original === 'dateint' || node.path.original === 'years_before')
  );
}

function reject(message: string): never {
  throw new VerificationTemplateError(message);
}

function assertNever(_value: never): never {
  throw new Error('Unsupported verification parameter type or format');
}

function parameterType(parameter: VerificationParameter): ExpressionType {
  switch (parameter.type) {
    case 'boolean':
      return { kind: 'boolean' };
    case 'string':
      switch (parameter.format) {
        case undefined:
          return { kind: 'string' };
        case 'date':
        case 'date-time':
          return { kind: 'date' };
        default:
          return assertNever(parameter.format);
      }
    case 'integer':
    case 'number': {
      const integralEnum =
        parameter.enum !== undefined &&
        parameter.enum.every((value) => Number.isInteger(value));
      const fixedInteger =
        parameter.minimum === parameter.maximum &&
        Number.isInteger(parameter.minimum);
      const integral =
        parameter.type === 'integer' || integralEnum || fixedInteger;
      const minimum =
        parameter.enum === undefined
          ? parameter.type === 'integer' && parameter.minimum !== undefined
            ? Math.ceil(parameter.minimum)
            : parameter.minimum
          : parameter.enum.reduce(
              (lower, value) => Math.min(lower, value),
              Infinity,
            );
      return { kind: integral ? 'integer' : 'number', minimum };
    }
    default:
      return assertNever(parameter);
  }
}

function referenceType(
  node: hbs.AST.PathExpression,
  parameters: VerificationParameters,
  used: Set<string>,
): ExpressionType {
  const name = node.parts[0];
  if (
    node.depth !== 0 ||
    node.parts.length !== 1 ||
    node.original !== `${node.data ? '@' : ''}${name}`
  ) {
    reject('Only simple parameter references and @now/@today are allowed');
  }
  if (node.data) {
    if (name !== 'now' && name !== 'today') {
      reject('Only @now and @today are allowed as system data');
    }
    return { kind: 'date' };
  }
  if (forbiddenHelpers.has(name)) reject('Built-in helpers are not allowed');
  if (!Object.hasOwn(parameters, name)) {
    reject(`Parameter '${name}' is not declared`);
  }
  used.add(name);
  return parameterType(parameters[name]);
}

function helperExpressionType(
  node: HelperCall,
  parameters: VerificationParameters,
  used: Set<string>,
  depth: number,
): ExpressionType {
  const name = node.path.original;
  if (node.path.data || node.path.depth !== 0 || node.path.parts.length !== 1) {
    reject('Only simple helper names are allowed');
  }
  const count = name === 'dateint' ? 1 : 2;
  if (node.params.length !== count) {
    reject(`${name} requires exactly ${count} argument(s)`);
  }
  const args = node.params.map((argument) =>
    expressionType(argument, parameters, used, depth + 1),
  );
  if (args[0].kind !== 'date') reject(`${name} requires a typed date`);
  if (name === 'dateint') return { kind: 'integer', minimum: 10101 };
  if (args[1].kind !== 'integer' || (args[1].minimum ?? -Infinity) < 0) {
    reject('years_before requires an integer with a nonnegative domain');
  }
  return { kind: 'date' };
}

function expressionType(
  node: hbs.AST.Node,
  parameters: VerificationParameters,
  used: Set<string>,
  depth: number,
): ExpressionType {
  if (isNumber(node)) {
    if (!Number.isFinite(node.value)) reject('Numeric literals must be finite');
    return {
      kind: Number.isInteger(node.value) ? 'integer' : 'number',
      minimum: node.value,
    };
  }
  if (isPath(node)) return referenceType(node, parameters, used);
  if (!isCall(node)) reject(`Unsupported template construct: ${node.type}`);
  if (depth > 8) reject('Template expression nesting cannot exceed 8 levels');
  if (node.hash !== undefined) reject('Hash arguments are not allowed');

  if (isHelperCall(node)) {
    return helperExpressionType(node, parameters, used, depth);
  }
  if (node.params.length > 0) reject('Unknown or forbidden helper');
  if (node.type === 'SubExpression')
    reject('Only helper subexpressions are allowed');
  return expressionType(node.path, parameters, used, depth);
}

function candidates(
  parameter: VerificationParameter,
  time: VerificationTimeContext,
): (string | number | boolean)[] {
  const values: (string | number | boolean)[] = [];
  if (Object.hasOwn(parameter, 'default') && parameter.default !== undefined) {
    values.push(parameter.default);
  }
  if (parameter.enum !== undefined) {
    return [...new Set([...values, ...parameter.enum])];
  }
  switch (parameter.type) {
    case 'integer':
    case 'number': {
      const lower =
        parameter.type === 'integer'
          ? Math.ceil(parameter.minimum ?? -Infinity)
          : (parameter.minimum ?? -Infinity);
      const upper =
        parameter.type === 'integer'
          ? Math.floor(parameter.maximum ?? Infinity)
          : (parameter.maximum ?? Infinity);
      values.push(Math.max(lower, Math.min(0, upper)));
      if (Number.isFinite(lower)) values.push(lower);
      if (Number.isFinite(upper)) values.push(upper);
      break;
    }
    case 'string':
      switch (parameter.format) {
        case 'date':
          values.push(time.today);
          break;
        case 'date-time':
          values.push(time.now);
          break;
        case undefined:
          values.push('');
          break;
        default:
          return assertNever(parameter.format);
      }
      break;
    case 'boolean':
      values.push(false, true);
      break;
    default:
      return assertNever(parameter);
  }
  return [...new Set(values)];
}

function parseValueExpression(source: string): hbs.AST.MustacheStatement {
  if (source.length > 1024) reject('Templates cannot exceed 1024 code units');
  if (source.includes('[') || source.includes(']')) {
    reject('Bracket references are not allowed');
  }
  let program: hbs.AST.Program;
  try {
    program = Handlebars.parse(source);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    reject('Invalid Handlebars syntax');
  }
  const statement = program.body[0];
  if (
    program.body.length !== 1 ||
    statement === undefined ||
    !isCall(statement) ||
    statement.type !== 'MustacheStatement' ||
    !statement.escaped ||
    statement.strip.open ||
    statement.strip.close
  ) {
    reject('A value must be exactly one escaped {{...}} expression');
  }
  return statement;
}

function trialRenderSlot(
  template: CheckedVerificationTemplate,
  parameters: VerificationParameters,
  references: Set<string>,
  used: Set<string>,
  time: VerificationTimeContext,
): void {
  const render = engine.compile<Record<string, unknown>>(template.source, {
    ...VERIFICATION_TEMPLATE_OPTIONS,
  });
  const samples = Object.fromEntries(
    Object.entries(parameters).map(([name, parameter]) => [
      name,
      candidates(parameter, time),
    ]),
  );
  const baseline = Object.fromEntries(
    Object.entries(samples).map(([name, values]) => [name, values[0]]),
  );
  const trial = (context: Record<string, unknown>): void => {
    predicateInt32(
      template.kind === 'literal'
        ? template.literalValue
        : render(context, { data: time }),
    );
  };
  trial(baseline);
  for (const name of references) {
    for (const value of samples[name]) trial({ ...baseline, [name]: value });
    used.add(name);
  }
}

function checkSlot(
  source: string,
  predicateIndex: number,
  parameters: VerificationParameters,
  used: Set<string>,
  time: VerificationTimeContext | undefined,
): CheckedVerificationTemplate {
  const statement = parseValueExpression(source);
  const references = new Set<string>();
  const result = expressionType(statement, parameters, references, 1);
  if (result.kind !== 'integer')
    reject('A predicate expression must return an integer');
  try {
    engine.precompile(source, { ...VERIFICATION_TEMPLATE_OPTIONS });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    reject('Template cannot be precompiled');
  }

  // Handlebars treats a standalone number as a context key, not a literal.
  const template: CheckedVerificationTemplate = isNumber(statement.path)
    ? {
        kind: 'literal',
        predicateIndex,
        source,
        literalValue: predicateInt32(statement.path.value),
      }
    : { kind: 'template', predicateIndex, source };
  if (time !== undefined) {
    trialRenderSlot(template, parameters, references, used, time);
  } else {
    for (const name of references) used.add(name);
  }
  return template;
}

function rejectStructuralTemplates(
  value: unknown,
  path: (string | number)[],
  issues: Issue[],
): void {
  if (
    typeof value === 'string' &&
    (value.includes('{{') || value.includes('}}'))
  ) {
    issues.push({
      path,
      message: 'Templates are allowed only in predicate values',
    });
  } else if (Array.isArray(value)) {
    value.forEach((item: unknown, index) =>
      rejectStructuralTemplates(item, [...path, index], issues),
    );
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      rejectStructuralTemplates(child, [...path, key], issues);
    }
  }
}

function checkPredicate(
  predicate: unknown,
  index: number,
  parameters: VerificationParameters,
  used: Set<string>,
  time: VerificationTimeContext | undefined,
  issues: Issue[],
): CheckedVerificationTemplate | undefined {
  if (!isRecord(predicate)) {
    issues.push({
      path: ['predicates', index],
      message: 'Expected a predicate object',
    });
    return;
  }
  const { value, ...structure } = predicate;
  rejectStructuralTemplates(structure, ['predicates', index], issues);
  try {
    if (typeof value === 'number') {
      predicateInt32(value);
      return;
    }
    if (typeof value !== 'string') {
      reject('A predicate value must be an int32 or a template string');
    }
    return checkSlot(value, index, parameters, used, time);
  } catch (error) {
    if (!(error instanceof VerificationTemplateError)) throw error;
    issues.push({
      path: ['predicates', index, 'value'],
      message: error.message,
    });
  }
}

function checkPredicates(
  predicates: unknown,
  parameters: VerificationParameters,
  used: Set<string>,
  time: VerificationTimeContext | undefined,
  issues: Issue[],
): CheckedVerificationTemplate[] {
  const templates: CheckedVerificationTemplate[] = [];
  if (predicates === undefined) return templates;
  if (!Array.isArray(predicates)) {
    issues.push({ path: ['predicates'], message: 'Expected an array' });
    return templates;
  }

  predicates.forEach((predicate: unknown, index) => {
    const template = checkPredicate(
      predicate,
      index,
      parameters,
      used,
      time,
      issues,
    );
    if (template !== undefined) templates.push(template);
  });
  return templates;
}

function checkTemplates(
  input: unknown,
  time: VerificationTimeContext | undefined,
): CheckedVerificationTemplates {
  if (!isRecord(input)) {
    throw new BadRequestException({
      code: 'BAD_REQUEST',
      message: 'Verification templates failed validation',
      details: [
        { path: [], message: 'Expected a query and optional parameters' },
      ],
    });
  }
  const { parameters, query, predicates } = input;
  const variablesSchema = deriveVariablesSchema(parameters);
  const used = new Set<string>();
  const issues: Issue[] = [];
  if (!isRecord(query)) {
    issues.push({
      path: ['query'],
      message: 'Expected a validated query object',
    });
  } else {
    rejectStructuralTemplates(query, ['query'], issues);
  }
  const templates = checkPredicates(
    predicates,
    variablesSchema.properties,
    used,
    time,
    issues,
  );
  for (const name of Object.keys(variablesSchema.properties)) {
    if (!used.has(name)) {
      issues.push({
        path: ['parameters', name],
        message: 'Every declared parameter must be used by a valid template',
      });
    }
  }
  if (issues.length > 0) {
    throw new BadRequestException({
      code: 'BAD_REQUEST',
      message: 'Verification templates failed validation',
      details: issues,
    });
  }
  return { variablesSchema, templates };
}

export function checkVerificationTemplates(
  input: unknown,
  time: VerificationTimeContext,
): CheckedVerificationTemplates {
  return checkTemplates(input, time);
}

export function checkPublishedVerificationTemplates(
  input: unknown,
): CheckedVerificationTemplates {
  return checkTemplates(input, undefined);
}

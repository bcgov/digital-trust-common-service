import { BadRequestException } from '@nestjs/common';
import Handlebars from 'handlebars';

import { checkVerificationTemplates } from './verification-template.checker';
import { createVerificationTimeContext } from './verification-template.helpers';

const instant = createVerificationTimeContext(new Date('2026-12-21T20:00:00Z'));
const query = {
  credentials: [
    {
      id: 'person',
      format: 'anoncreds',
      trusted_authorities: [
        { type: 'did', values: ['did:indy:example:issuer'] },
      ],
      claims: [{ id: 'name', path: ['given_name'] }],
    },
  ],
};
const predicate = {
  id: 'adult',
  credential: 'person',
  path: ['birthdate_dateint'],
  op: '<=',
};
const age = { type: 'integer', minimum: 0, maximum: 100, default: 19 };
const profile = (value: unknown, parameters: unknown = {}): object => ({
  query,
  predicates: [{ ...predicate, value }],
  parameters,
});

function responseFor(input: unknown): unknown {
  try {
    checkVerificationTemplates(input, instant);
  } catch (error) {
    if (error instanceof BadRequestException) return error.getResponse();
    throw error;
  }
  throw new Error('Expected invalid templates');
}

describe('checkVerificationTemplates', () => {
  it('accepts a reveal-only query and numeric predicates without parameters', () => {
    expect(checkVerificationTemplates({ query }, instant).templates).toEqual(
      [],
    );
    expect(checkVerificationTemplates(profile(19), instant).templates).toEqual(
      [],
    );
  });

  it('accepts standard and mixed credential formats without validating format rules', () => {
    const sdJwt = {
      id: 'identity',
      format: 'dc+sd-jwt',
      meta: { vct_values: ['https://example.test/identity'] },
      claims: [{ path: ['given_name'], values: ['Jamie'] }],
    };
    const mdoc = {
      id: 'licence',
      format: 'mso_mdoc',
      meta: { doctype_value: 'org.iso.18013.5.1.mDL' },
      claims: [{ path: ['org.iso.18013.5.1', 'family_name'] }],
    };
    for (const credentials of [
      [sdJwt],
      [mdoc],
      [...query.credentials, sdJwt, mdoc],
    ]) {
      const input = { query: { credentials } };
      const original = structuredClone(input);
      expect(checkVerificationTemplates(input, instant).templates).toEqual([]);
      expect(input).toEqual(original);
    }
    expect(
      checkVerificationTemplates(
        {
          ...profile('{{dateint @today}}'),
          query: { credentials: [...query.credentials, sdJwt, mdoc] },
        },
        instant,
      ).templates,
    ).toEqual([
      { kind: 'template', predicateIndex: 0, source: '{{dateint @today}}' },
    ]);
  });

  it('checks format-specific fields without stripping them', () => {
    expect(
      responseFor({
        query: {
          credentials: [
            {
              id: 'identity',
              format: 'dc+sd-jwt',
              meta: { vct_values: ['{{credential_type}}'] },
            },
          ],
        },
      }),
    ).toMatchObject({
      details: [
        {
          path: ['query', 'credentials', 0, 'meta', 'vct_values', 0],
          message: 'Templates are allowed only in predicate values',
        },
      ],
    });
  });

  it.each([
    undefined,
    null,
    true,
    {},
    [],
    NaN,
    Infinity,
    19.5,
    -2147483649,
    2147483648,
    '19',
    '',
  ])(
    'still rejects invalid predicate values %p at the slot boundary',
    (value) => {
      expect(responseFor(profile(value))).toMatchObject({
        details: [
          {
            path: ['predicates', 0, 'value'],
            message: expect.any(String),
          },
        ],
      });
    },
  );

  it.each([
    { query: null },
    { query, predicates: null },
    { query, predicates: {} },
    { query, predicates: [null] },
  ])('rejects malformed checker inputs %p', (input) => {
    expect(() => checkVerificationTemplates(input, instant)).toThrow(
      BadRequestException,
    );
  });

  it('checks a predicate-only age profile and derives required variables', () => {
    const source = '{{dateint (years_before @today age)}}';
    const input = {
      ...profile(source, {
        age: { type: 'integer', minimum: 19, maximum: 100 },
      }),
      query: {
        credentials: [
          {
            id: 'person',
            format: 'anoncreds',
            trusted_authorities: query.credentials[0].trusted_authorities,
          },
        ],
      },
    };
    const original = structuredClone(input);

    expect(checkVerificationTemplates(input, instant)).toEqual({
      variablesSchema: {
        type: 'object',
        properties: { age: { type: 'integer', minimum: 19, maximum: 100 } },
        required: ['age'],
        additionalProperties: false,
      },
      templates: [{ kind: 'template', predicateIndex: 0, source }],
    });
    expect(input).toEqual(original);
  });

  it.each([
    '{{dateint (years_before @today 19)}}',
    '{{dateint @now}}',
    '{{dateint @today}}',
    '{{-2147483648}}',
    '{{2147483647}}',
  ])('accepts the value expression %s', (source) => {
    expect(
      checkVerificationTemplates(profile(source), instant).templates,
    ).toHaveLength(1);
  });

  it('records standalone numeric literals without treating them as context keys', () => {
    expect(
      checkVerificationTemplates(profile('{{19}}'), instant).templates[0],
    ).toEqual({
      kind: 'literal',
      predicateIndex: 0,
      source: '{{19}}',
      literalValue: 19,
    });
  });

  it.each([
    ['blocks', '{{#if age}}{{age}}{{/if}}'],
    ['partials', '{{> age}}'],
    ['partial blocks', '{{#> age}}x{{/age}}'],
    ['decorators', '{{*age}}'],
    ['decorator blocks', '{{#*age}}x{{/age}}'],
    ['comments', '{{! age}}'],
    ['long comments', '{{!-- age --}}'],
    ['hash arguments', '{{dateint date=@today}}'],
    ['this', '{{this}}'],
    ['this traversal', '{{this.age}}'],
    ['parent traversal', '{{../age}}'],
    ['relative traversal', '{{./age}}'],
    ['property traversal', '{{age.value}}'],
    ['slash traversal', '{{age/value}}'],
    ['bracket references', '{{[age]}}'],
    ['other system data', '{{@root}}'],
    ['system property traversal', '{{@today.value}}'],
    ['prototype traversal', '{{age.__proto__}}'],
    ['lookup', '{{lookup age age}}'],
    ['if', '{{if age}}'],
    ['unless', '{{unless age}}'],
    ['each', '{{each age}}'],
    ['with', '{{with age}}'],
    ['log', '{{log age}}'],
    ['helperMissing', '{{helperMissing age}}'],
    ['unknown helpers', '{{unknown age}}'],
    ['missing helper arguments', '{{dateint}}'],
    ['missing nested arguments', '{{dateint (years_before @today)}}'],
    ['extra helper arguments', '{{dateint @today 19}}'],
    ['triple braces', '{{{age}}}'],
    ['unescaped expressions', '{{& age}}'],
    ['whitespace control', '{{~age~}}'],
    ['multiple expressions', '{{age}}{{age}}'],
    ['surrounding text', 'age: {{age}}'],
    ['string literals', '{{dateint "2026-12-21"}}'],
    ['boolean literals', '{{true}}'],
    ['null literals', '{{null}}'],
    ['undefined literals', '{{undefined}}'],
    ['a bare date', '{{@today}}'],
    ['a fractional result', '{{19.5}}'],
    ['an overflowing result', '{{2147483648}}'],
    ['invalid date arguments', '{{dateint age}}'],
    ['negative year offsets', '{{dateint (years_before @today -1)}}'],
    ['fractional year offsets', '{{dateint (years_before @today 1.5)}}'],
    ['a non-helper subexpression', '{{dateint (age)}}'],
    ['invalid syntax', '{{dateint (}}'],
  ])('rejects %s', (_label, source) => {
    expect(responseFor(profile(source, { age }))).toMatchObject({
      code: 'BAD_REQUEST',
      details: expect.arrayContaining([
        {
          path: ['predicates', 0, 'value'],
          message: expect.any(String),
        },
      ]),
    });
  });

  it('never accepts a caller-supplied AST as a template', () => {
    expect(() =>
      checkVerificationTemplates(
        profile(Handlebars.parse('{{dateint @today}}')),
        instant,
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects undeclared references and unused declarations in one response', () => {
    try {
      checkVerificationTemplates(
        profile('{{missing}}', { unused: { type: 'integer' } }),
        instant,
      );
      throw new Error('Expected invalid templates');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      if (!(error instanceof BadRequestException)) throw error;
      expect(error.getResponse()).toEqual({
        code: 'BAD_REQUEST',
        message: 'Verification templates failed validation',
        details: [
          {
            path: ['predicates', 0, 'value'],
            message: "Parameter 'missing' is not declared",
          },
          {
            path: ['parameters', 'unused'],
            message:
              'Every declared parameter must be used by a valid template',
          },
        ],
      });
    }
  });

  it('checks numeric bounds and every enum member, not only defaults', () => {
    for (const parameter of [
      { type: 'integer', default: 19, maximum: 2147483648 },
      { type: 'integer', default: 19, enum: [19, 2147483648] },
    ]) {
      expect(() =>
        checkVerificationTemplates(
          profile('{{age}}', { age: parameter }),
          instant,
        ),
      ).toThrow(BadRequestException);
    }
  });

  it('requires numeric/date domains compatible with helper arguments', () => {
    for (const parameter of [
      { type: 'integer', default: 19 },
      { type: 'number', minimum: 0, maximum: 100, default: 19 },
      { type: 'boolean', default: true },
    ]) {
      expect(() =>
        checkVerificationTemplates(
          profile('{{dateint (years_before @today age)}}', { age: parameter }),
          instant,
        ),
      ).toThrow(BadRequestException);
    }
    expect(
      checkVerificationTemplates(
        profile('{{age}}', { age: { type: 'number', enum: [19, 21] } }),
        instant,
      ).templates,
    ).toHaveLength(1);
  });

  it('accepts exactly 1024 code units, but rejects 1025', () => {
    const source = `{{${' '.repeat(1017)}age}}`;
    expect(source).toHaveLength(1024);
    expect(
      checkVerificationTemplates(profile(source, { age }), instant).templates,
    ).toHaveLength(1);
    expect(() =>
      checkVerificationTemplates(
        profile(source.replace('age', ' age'), { age }),
        instant,
      ),
    ).toThrow(BadRequestException);
  });

  it('accepts exactly eight expression levels, but rejects nine', () => {
    const nested = (count: number): string =>
      `{{dateint ${'(years_before '.repeat(count)}@today${' 0)'.repeat(count)}}}`;
    expect(
      checkVerificationTemplates(profile(nested(7)), instant).templates,
    ).toHaveLength(1);
    expect(() =>
      checkVerificationTemplates(profile(nested(8)), instant),
    ).toThrow(BadRequestException);
  });

  it('rejects templates in paths and trusted authorities rather than rendering them', () => {
    const input = {
      query: {
        credentials: [
          {
            ...query.credentials[0],
            trusted_authorities: [{ type: 'did', values: ['{{issuer}}'] }],
            claims: [{ id: 'name', path: ['{{attribute}}'] }],
          },
        ],
      },
    };
    expect(() => checkVerificationTemplates(input, instant)).toThrow(
      BadRequestException,
    );
  });

  it('keeps plain time parameters separate from system data', () => {
    expect(
      checkVerificationTemplates(
        profile('{{today}}', { today: { type: 'integer', default: 19 } }),
        instant,
      ).templates,
    ).toHaveLength(1);
    expect(() =>
      checkVerificationTemplates(
        profile('{{dateint @today}}', {
          today: { type: 'string', default: '2026-12-20' },
        }),
        instant,
      ),
    ).toThrow(BadRequestException);
  });
});

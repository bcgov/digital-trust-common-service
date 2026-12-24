import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import type Handlebars from 'handlebars';

import {
  deriveVariablesSchema,
  type VerificationParameters,
} from './verification-parameters';
import * as checker from './verification-template.checker';
import * as helpers from './verification-template.helpers';
import {
  VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES,
  VerificationTemplateRenderer,
  type VerificationTemplateProfile,
} from './verification-template.renderer';

const instant = new Date('2026-12-21T20:00:00Z');
const ageTemplate = '{{dateint (years_before @today minimum_age)}}';

interface Predicate {
  id: string;
  credential: string;
  path: string[];
  op: string;
  value: string | number;
}

function profile(
  values: (string | number)[] = [ageTemplate],
  parameters: VerificationParameters = {
    minimum_age: { type: 'integer', minimum: 0, maximum: 100, default: 19 },
  },
): VerificationTemplateProfile<Predicate> {
  return {
    tenantId: 'tenant-a',
    id: 'profile-a',
    version: '1.0',
    status: 'published',
    query: {
      credentials: [
        {
          id: 'person',
          format: 'dc+sd-jwt',
          meta: { vct_values: ['https://example.test/identity'] },
          claims: [{ path: ['given_name'] }],
        },
      ],
    },
    predicates: values.map((value, index) => ({
      id: `predicate_${index}`,
      credential: 'person',
      path: ['birthdate_dateint'],
      op: '<=',
      value,
    })),
    variablesSchema: deriveVariablesSchema(parameters),
  };
}

function setup(): {
  renderer: VerificationTemplateRenderer;
  compile: jest.SpiedFunction<typeof Handlebars.compile>;
  timeContext: jest.SpiedFunction<typeof helpers.createVerificationTimeContext>;
} {
  const engine = helpers.createVerificationHandlebars();
  const compile = jest.spyOn(engine, 'compile');
  jest.spyOn(helpers, 'createVerificationHandlebars').mockReturnValue(engine);
  const timeContext = jest.spyOn(helpers, 'createVerificationTimeContext');
  return {
    renderer: new VerificationTemplateRenderer(),
    compile,
    timeContext,
  };
}

function responseFor(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    if (error instanceof BadRequestException) return error.getResponse();
    throw error;
  }
  throw new Error('Expected rendering to fail');
}

describe('VerificationTemplateRenderer', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('renders defaults and supplied values with fresh data on cache hits', () => {
    const { renderer, compile, timeContext } = setup();
    const definition = profile();
    const first = renderer.render(definition, undefined, instant);
    const second = renderer.render(
      definition,
      { minimum_age: 21 },
      new Date('2026-12-22T20:00:00Z'),
    );
    expect(first.variables).toEqual({ minimum_age: 19 });
    expect(first.predicates[0]).toEqual({
      id: 'predicate_0',
      credential: 'person',
      path: ['birthdate_dateint'],
      op: '<=',
      value: 20071221,
    });
    expect(second.variables).toEqual({ minimum_age: 21 });
    expect(second.predicates[0].value).toBe(20051222);
    expect(first.time).toEqual({
      now: '2026-12-21T20:00:00.000Z',
      today: '2026-12-21',
    });
    expect(second.time).toEqual({
      now: '2026-12-22T20:00:00.000Z',
      today: '2026-12-22',
    });
    expect(compile).toHaveBeenCalledTimes(1);
    expect(timeContext).toHaveBeenCalledTimes(2);
  });

  it('uses the supplied instant across predicates on both cache misses and hits', () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const { renderer, timeContext } = setup();
    const definition = profile(['{{dateint @now}}', '{{dateint @today}}'], {});
    const firstInstant = new Date('2026-07-02T06:59:59Z');
    const secondInstant = new Date('2026-07-02T07:00:00Z');
    const first = renderer.render(definition, undefined, firstInstant);
    const second = renderer.render(definition, undefined, secondInstant);
    expect(first.predicates.map(({ value }) => value)).toEqual([
      20260701, 20260701,
    ]);
    expect(second.predicates.map(({ value }) => value)).toEqual([
      20260702, 20260702,
    ]);
    expect(timeContext).toHaveBeenCalledTimes(2);
    expect(timeContext).toHaveBeenNthCalledWith(1, firstInstant);
    expect(timeContext).toHaveBeenNthCalledWith(2, secondInstant);
  });

  it('handles numeric predicates, zero literals, int32 limits, and reveal-only profiles', () => {
    const { renderer, compile } = setup();
    const definition = profile(
      [19, 0, -2147483648, 2147483647, '{{0}}', '{{-19}}', '{{2147483647}}'],
      {},
    );
    expect(
      renderer
        .render(definition, {}, instant)
        .predicates.map(({ value }) => value),
    ).toEqual([19, 0, -2147483648, 2147483647, 0, -19, 2147483647]);
    expect(compile).not.toHaveBeenCalled();

    const revealOnly = profile([], {});
    revealOnly.id = 'reveal-only';
    delete revealOnly.predicates;
    expect(renderer.render(revealOnly, undefined, instant)).toEqual({
      variables: {},
      time: { now: '2026-12-21T20:00:00.000Z', today: '2026-12-21' },
      predicates: [],
    });
  });

  it('does not mutate or share profile metadata, variables, or previous results', () => {
    const { renderer } = setup();
    const definition = profile();
    const original = structuredClone(definition);
    const variables = { minimum_age: 21 };
    const first = renderer.render(definition, variables, instant);
    first.predicates[0].path.push('changed');
    first.predicates[0].value = 0;
    first.variables.minimum_age = 99;
    first.time.today = '1900-01-01';
    const second = renderer.render(definition, variables, instant);
    expect(second.predicates[0].path).toEqual(['birthdate_dateint']);
    expect(second.predicates[0].value).toBe(20051221);
    expect(second.variables).toEqual({ minimum_age: 21 });
    expect(second.time.today).toBe('2026-12-21');
    expect(definition).toEqual(original);
    expect(variables).toEqual({ minimum_age: 21 });
  });

  it('isolates cached templates by tenant, profile ID, and published version', () => {
    const { renderer, compile } = setup();
    const definitions = [
      profile(['{{dateint @today}}'], {}),
      {
        ...profile(['{{dateint (years_before @today 1)}}'], {}),
        tenantId: 'tenant-b',
      },
      {
        ...profile(['{{dateint (years_before @today 2)}}'], {}),
        id: 'profile-b',
      },
      {
        ...profile(['{{dateint (years_before @today 3)}}'], {}),
        version: '2.0',
      },
    ];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        definitions.map(
          (definition) =>
            renderer.render(definition, {}, instant).predicates[0].value,
        ),
      ).toEqual([20261221, 20251221, 20241221, 20231221]);
    }
    expect(compile).toHaveBeenCalledTimes(4);
  });

  it('bounds cache retention and evicts the least recently used version', () => {
    const { renderer, compile } = setup();
    const definition = profile();
    for (
      let index = 0;
      index < VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES;
      index += 1
    ) {
      renderer.render({ ...definition, version: String(index) }, {}, instant);
    }
    expect(compile).toHaveBeenCalledTimes(
      VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES,
    );
    renderer.render({ ...definition, version: '0' }, {}, instant);
    renderer.render({ ...definition, version: 'new' }, {}, instant);
    renderer.render({ ...definition, version: '0' }, {}, instant);
    expect(compile).toHaveBeenCalledTimes(
      VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES + 1,
    );
    renderer.render({ ...definition, version: '1' }, {}, instant);
    expect(compile).toHaveBeenCalledTimes(
      VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES + 2,
    );
  });

  it.each(['draft', 'deprecated'] as const)(
    'rejects %s profiles even when their published identity is cached',
    (status) => {
      const { renderer, compile } = setup();
      const definition = profile();
      renderer.render(definition, {}, instant);
      expect(() =>
        renderer.render({ ...definition, status }, {}, instant),
      ).toThrow(ConflictException);
      expect(compile).toHaveBeenCalledTimes(1);
    },
  );

  it('revalidates every call and aggregates missing, unknown, and invalid variables', () => {
    const { renderer, compile } = setup();
    const definition = profile(['{{age}}', '{{score}}'], {
      age: { type: 'integer', minimum: 0, maximum: 100 },
      score: { type: 'integer' },
    });
    const invalid = { age: '19', extra: true, '@today': '1900-01-01' };
    const expected = responseFor(() =>
      renderer.render(definition, invalid, instant),
    );
    expect(expected).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification variables failed validation',
      details: expect.arrayContaining([
        {
          path: ['variables', 'score'],
          message: "must have required property 'score'",
        },
        {
          path: ['variables', 'extra'],
          message: 'must NOT have additional properties',
        },
        {
          path: ['variables', '@today'],
          message: 'must NOT have additional properties',
        },
        { path: ['variables', 'age'], message: 'must be integer' },
      ]),
    });
    expect(compile).not.toHaveBeenCalled();
    renderer.render(definition, { age: 19, score: 0 }, instant);
    expect(
      responseFor(() => renderer.render(definition, invalid, instant)),
    ).toEqual(expected);
    expect(compile).toHaveBeenCalledTimes(2);
  });

  it('keeps declared now/today parameters separate from system data and never evaluates variable syntax', () => {
    const { renderer } = setup();
    const definition = profile(
      ['{{dateint @now}}', '{{dateint @today}}', '{{now}}', '{{today}}'],
      { now: { type: 'integer' }, today: { type: 'integer' } },
    );
    expect(
      renderer
        .render(definition, { now: 0, today: 1 }, instant)
        .predicates.map(({ value }) => value),
    ).toEqual([20261221, 20261221, 0, 1]);
    expect(
      responseFor(() =>
        renderer.render(
          definition,
          { now: '{{dateint @now}}', today: 1 },
          instant,
        ),
      ),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification variables failed validation',
      details: [{ path: ['variables', 'now'], message: 'must be integer' }],
    });
  });

  it('rejects unsafe sources before compiling them or populating the cache', () => {
    const { renderer, compile } = setup();
    try {
      renderer.render(profile(['{{lookup this 0}}'], {}), {}, instant);
      throw new Error('Expected an invalid published profile');
    } catch (error) {
      expect(error).toBeInstanceOf(InternalServerErrorException);
      if (!(error instanceof InternalServerErrorException)) throw error;
      expect(error.cause).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual(
        expect.objectContaining({
          statusCode: 500,
          message: 'Published verification profile is invalid',
        }),
      );
    }
    expect(compile).not.toHaveBeenCalled();
    expect(renderer.render(profile(), {}, instant).predicates[0].value).toBe(
      20071221,
    );
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('reports an invalid stored default as a profile error, not a variable error', () => {
    const { renderer } = setup();
    const definition = profile(['{{age}}'], {
      age: { type: 'integer', minimum: 0, default: 1 },
    });
    definition.variablesSchema.properties.age = {
      type: 'integer',
      minimum: 0,
      default: -1,
    };

    expect(() => renderer.render(definition, undefined, instant)).toThrow(
      InternalServerErrorException,
    );
  });

  it.each([
    ['changed source', ['{{lookup this 0}}']],
    ['replaced source', [19]],
    ['removed source', []],
  ])(
    'rejects %s under an already cached published identity',
    (_label, values) => {
      const { renderer } = setup();
      renderer.render(profile(['{{dateint @today}}'], {}), {}, instant);
      expect(() => renderer.render(profile(values, {}), {}, instant)).toThrow(
        InternalServerErrorException,
      );
    },
  );

  it('rejects an added source under an already cached published identity', () => {
    const { renderer } = setup();
    renderer.render(profile([], {}), {}, instant);
    expect(() =>
      renderer.render(profile(['{{dateint @today}}'], {}), {}, instant),
    ).toThrow(InternalServerErrorException);
  });

  it('does not repeat time-dependent publish trials on a cache miss', () => {
    const early = new Date('2026-01-02T20:00:00Z');
    const later = new Date('2027-01-02T20:00:00Z');
    const definition = profile(['{{dateint (years_before @today age)}}'], {
      age: { type: 'integer', minimum: 0, maximum: 2026 },
    });
    const input = {
      query: definition.query,
      predicates: definition.predicates,
      parameters: definition.variablesSchema.properties,
    };

    expect(() =>
      checker.checkVerificationTemplates(
        input,
        helpers.createVerificationTimeContext(later),
      ),
    ).not.toThrow();
    expect(() =>
      checker.checkVerificationTemplates(
        input,
        helpers.createVerificationTimeContext(early),
      ),
    ).toThrow(BadRequestException);

    const warm = new VerificationTemplateRenderer();
    warm.render(definition, { age: 0 }, later);
    const cached = warm.render(definition, { age: 0 }, early);
    const cold = new VerificationTemplateRenderer().render(
      definition,
      { age: 0 },
      early,
    );
    expect(cold.predicates[0].value).toBe(20260102);
    expect(cached).toEqual(cold);
  });

  it('propagates unexpected checker failures', () => {
    const failure = new Error('Unexpected checker failure');
    jest
      .spyOn(checker, 'checkPublishedVerificationTemplates')
      .mockImplementationOnce(() => {
        throw failure;
      });
    expect(() =>
      new VerificationTemplateRenderer().render(profile(), {}, instant),
    ).toThrow(failure);
  });

  it('rejects runtime int32 overflow that representative trials cannot exhaust', () => {
    const { renderer } = setup();
    const definition = profile(['{{score}}'], {
      score: { type: 'integer', default: 0 },
    });
    const expected = {
      code: 'BAD_REQUEST',
      message: 'Verification predicates failed rendering',
      details: [
        {
          path: ['predicates', 0, 'value'],
          message: 'Predicate output must be an int32',
        },
      ],
    };
    expect(
      responseFor(() =>
        renderer.render(definition, { score: 2147483648 }, instant),
      ),
    ).toEqual(expected);
    expect(
      responseFor(() =>
        renderer.render(definition, { score: -2147483649 }, instant),
      ),
    ).toEqual(expected);
    expect(
      renderer.render(definition, { score: 2147483647 }, instant).predicates[0]
        .value,
    ).toBe(2147483647);
  });

  it('reports runtime helper failures without caching failed results', () => {
    const { renderer, compile } = setup();
    const definition = profile(['{{dateint (years_before birthdate years)}}'], {
      birthdate: { type: 'string', format: 'date' },
      years: { type: 'integer', minimum: 0, maximum: 100 },
    });
    expect(
      responseFor(() =>
        renderer.render(
          definition,
          { birthdate: '0001-01-01', years: 1 },
          instant,
        ),
      ),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification predicates failed rendering',
      details: [
        {
          path: ['predicates', 0, 'value'],
          message: 'Date is outside years 0001-9999',
        },
      ],
    });
    expect(
      renderer.render(
        definition,
        { birthdate: '2000-02-29', years: 1 },
        instant,
      ).predicates[0].value,
    ).toBe(19990228);
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported timestamps at the variable path before rendering', () => {
    const { renderer } = setup();
    const definition = profile(['{{dateint timestamp}}'], {
      timestamp: { type: 'string', format: 'date-time' },
    });

    expect(
      responseFor(() =>
        renderer.render(
          definition,
          { timestamp: '2026-12-21T11:00:00+0100' },
          instant,
        ),
      ),
    ).toEqual({
      code: 'BAD_REQUEST',
      message: 'Verification variables failed validation',
      details: [
        {
          path: ['variables', 'timestamp'],
          message: 'must match format "date-time"',
        },
      ],
    });
    expect(
      renderer.render(
        definition,
        { timestamp: '2026-12-21T11:00:00+01:00' },
        instant,
      ).predicates[0].value,
    ).toBe(20261221);
  });

  it('propagates unexpected implementation errors rather than disguising them as input errors', () => {
    const { renderer, compile } = setup();
    const error = new Error('Unexpected renderer failure');
    compile.mockReturnValue(() => {
      throw error;
    });
    expect(() => renderer.render(profile(), {}, instant)).toThrow(error);
  });
});

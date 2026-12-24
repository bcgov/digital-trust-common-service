import {
  createVerificationHandlebars,
  createVerificationTimeContext,
  dateint,
  predicateInt32,
  VERIFICATION_TEMPLATE_OPTIONS,
  VerificationTemplateError,
  yearsBefore,
} from './verification-template.helpers';

describe('verification template date helpers', () => {
  it.each([
    ['2024-02-29', 19, '2005-02-28'],
    ['2024-02-29', 4, '2020-02-29'],
    ['2104-02-29', 4, '2100-02-28'],
    ['2026-12-21', 0, '2026-12-21'],
    ['0001-01-01', 0, '0001-01-01'],
  ])('subtracts calendar years from %s', (date, years, expected) => {
    expect(yearsBefore(date, years)).toBe(expected);
  });

  it.each([
    ['2025-12-21T07:59:59Z', 20251220],
    ['2025-12-21T08:00:00Z', 20251221],
    ['2026-07-01T06:59:59Z', 20260630],
    ['2026-07-01T07:00:00Z', 20260701],
    ['2026-12-21T00:00:00-08:00', 20261221],
    ['0001-01-01', 10101],
    ['9999-12-31', 99991231],
  ])('uses the Vancouver date for %s', (date, expected) => {
    expect(dateint(date)).toBe(expected);
  });

  it('creates now and today from one supplied instant', () => {
    expect(
      createVerificationTimeContext(new Date('2025-12-21T07:59:59.123Z')),
    ).toEqual({
      now: '2025-12-21T07:59:59.123Z',
      today: '2025-12-20',
    });
  });

  it.each([
    '2023-02-29',
    '2024-02-30',
    '2026-13-01',
    '2026-00-01',
    '0000-01-01',
    '10000-01-01',
    '2026-12-21\n',
    '2026-12-21T11:00:00',
    '2026-12-21T24:00:00Z',
    '2026-12-21T00:60:00Z',
    '2026-12-21T00:00:60Z',
    '2026-12-21T00:00:00+24:00',
    '2026-12-21T00:00:00+00:60',
    '2026-02-30T00:00:00Z',
    '{{dateint @today}}',
  ])(
    'rejects invalid date input %p without normalizing or rendering it',
    (date) => {
      expect(() => dateint(date)).toThrow(VerificationTemplateError);
    },
  );

  it.each([-1, 1.5, NaN, Infinity, '19', undefined])(
    'rejects an invalid year offset %p',
    (years) => {
      expect(() => yearsBefore('2026-12-21', years)).toThrow(
        VerificationTemplateError,
      );
    },
  );

  it('rejects missing/extra arguments and calendar underflow', () => {
    expect(() => yearsBefore('2026-12-21')).toThrow('two arguments');
    expect(() => yearsBefore('2026-12-21', 19, 20)).toThrow('two arguments');
    expect(() => yearsBefore('0001-01-01', 1)).toThrow('0001-9999');
    expect(() => dateint()).toThrow('one argument');
    expect(() => dateint('2026-12-21', 19)).toThrow('one argument');
  });

  it('rejects missing Handlebars helper arguments instead of producing NaN', () => {
    const engine = createVerificationHandlebars();
    const time = createVerificationTimeContext(
      new Date('2026-12-21T20:00:00Z'),
    );
    for (const source of ['{{years_before @today}}', '{{dateint}}']) {
      const render = engine.compile(source, VERIFICATION_TEMPLATE_OPTIONS);
      expect(() => render({}, { data: time })).toThrow(
        VerificationTemplateError,
      );
    }
    expect(
      engine.compile(
        '{{dateint (years_before @today age)}}',
        VERIFICATION_TEMPLATE_OPTIONS,
      )({ age: 19 }, { data: time }),
    ).toBe('20071221');
  });
});

describe('predicateInt32', () => {
  it.each([-2147483648, 2147483647, '0', '-2147483648', '2147483647'])(
    'accepts the integer result %p',
    (value) => {
      expect(predicateInt32(value)).toBe(Number(value));
    },
  );

  it.each([
    -2147483649,
    2147483648,
    NaN,
    Infinity,
    1.5,
    '',
    '19x',
    '19.5',
    ' 19',
    '19\n',
    '1e3',
    'NaN',
  ])('rejects non-int32 output %p', (value) => {
    expect(() => predicateInt32(value)).toThrow(VerificationTemplateError);
  });
});

import Handlebars from 'handlebars';

export interface VerificationTimeContext {
  now: string;
  today: string;
}

export class VerificationTemplateError extends Error {}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?![\s\S])/;

const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  era: 'short',
});

export function createVerificationTimeContext(
  instant: Date,
): VerificationTimeContext {
  return { now: instant.toISOString(), today: localDate(instant) };
}

function localDate(instant: Date): string {
  const parts = calendar.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.find((entry) => entry.type === type)?.value;
    if (value === undefined) {
      throw new VerificationTemplateError('Cannot resolve calendar date');
    }
    return value;
  };
  if (part('era') !== 'AD') {
    throw new VerificationTemplateError('Date is outside years 0001-9999');
  }
  const result = `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
  assertDate(result);
  return result;
}

function assertDate(value: string): void {
  if (!DATE_PATTERN.test(value)) {
    throw new VerificationTemplateError('Expected a YYYY-MM-DD date');
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
    throw new VerificationTemplateError('Invalid calendar date');
  }
}

function calendarDate(value: unknown): string {
  if (typeof value !== 'string') {
    throw new VerificationTemplateError('Expected a date string');
  }
  if (DATE_PATTERN.test(value)) {
    assertDate(value);
    return value;
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?![\s\S])/i.test(
      value,
    )
  ) {
    throw new VerificationTemplateError(
      'Expected a date or RFC 3339 timestamp with a timezone',
    );
  }
  assertDate(value.slice(0, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  const offset = /[+-](\d{2}):(\d{2})$/.exec(value);
  if (
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    (offset !== null && (Number(offset[1]) > 23 || Number(offset[2]) > 59))
  ) {
    throw new VerificationTemplateError('Invalid timestamp');
  }
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) {
    throw new VerificationTemplateError('Invalid timestamp');
  }
  return localDate(instant);
}

export function isVerificationDate(
  value: string,
  format: 'date' | 'date-time',
): boolean {
  if (DATE_PATTERN.test(value) !== (format === 'date')) return false;
  try {
    calendarDate(value);
    return true;
  } catch (error) {
    if (error instanceof VerificationTemplateError) return false;
    throw error;
  }
}

export function yearsBefore(...args: unknown[]): string {
  if (args.length !== 2) {
    throw new VerificationTemplateError('years_before requires two arguments');
  }
  const [value, years] = args;
  if (typeof years !== 'number' || !Number.isInteger(years) || years < 0) {
    throw new VerificationTemplateError(
      'years_before requires a nonnegative integer offset',
    );
  }
  const date = calendarDate(value);
  const year = Number(date.slice(0, 4)) - years;
  if (year < 1) {
    throw new VerificationTemplateError('Date is outside years 0001-9999');
  }
  let suffix = date.slice(4);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (suffix === '-02-29' && !leap) suffix = '-02-28';
  return `${String(year).padStart(4, '0')}${suffix}`;
}

export function dateint(...args: unknown[]): number {
  if (args.length !== 1) {
    throw new VerificationTemplateError('dateint requires one argument');
  }
  return Number(calendarDate(args[0]).replaceAll('-', ''));
}

export function predicateInt32(value: string | number): number {
  if (typeof value === 'string' && !/^-?(?:0|[1-9]\d*)(?![\s\S])/.test(value)) {
    throw new VerificationTemplateError('Predicate output must be an int32');
  }
  const result = Number(value);
  if (
    !Number.isInteger(result) ||
    result < -2147483648 ||
    result > 2147483647
  ) {
    throw new VerificationTemplateError('Predicate output must be an int32');
  }
  return result;
}

export function createVerificationHandlebars(): typeof Handlebars {
  const engine = Handlebars.create();
  engine.registerHelper('years_before', (...args: unknown[]) =>
    yearsBefore(...args.slice(0, -1)),
  );
  engine.registerHelper('dateint', (...args: unknown[]) =>
    dateint(...args.slice(0, -1)),
  );
  return engine;
}

export const VERIFICATION_TEMPLATE_OPTIONS: CompileOptions = {
  strict: true,
  noEscape: true,
  knownHelpersOnly: true,
  knownHelpers: { years_before: true, dateint: true },
};

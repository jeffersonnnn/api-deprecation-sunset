/**
 * Date and clock utilities shared across policy evaluation, header
 * generation, brownout scheduling and reporting.
 *
 * All date handling in the library should flow through these helpers so
 * that parsing, validation and serialization stay consistent.
 */

export type DateInput = Date | string | number;

/** A function returning the current time. Injectable for deterministic tests. */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export const MS_PER_DAY = 86_400_000;

export class InvalidDateError extends Error {
  readonly input: unknown;

  constructor(label: string, input: unknown) {
    super(`Invalid ${label}: ${String(input)}`);
    this.name = 'InvalidDateError';
    this.input = input;
  }
}

/**
 * Normalize a date-like value into a fresh Date instance.
 * Throws InvalidDateError when the value cannot be parsed.
 */
export function toDate(input: DateInput, label = 'date'): Date {
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new InvalidDateError(label, input);
  }
  return date;
}

/** Like toDate, but returns undefined for missing input instead of throwing. */
export function toOptionalDate(input: DateInput | undefined, label = 'date'): Date | undefined {
  return input === undefined ? undefined : toDate(input, label);
}

/** IMF-fixdate as required by the Sunset header (RFC 8594). */
export function toHttpDate(input: DateInput): string {
  return toDate(input).toUTCString();
}

/** Structured-field date as used by the Deprecation header (RFC 9745), e.g. "@1688169599". */
export function toStructuredDate(input: DateInput): string {
  return `@${Math.floor(toDate(input).getTime() / 1000)}`;
}

/**
 * Whole days remaining until the target. Partial days round up so that a
 * sunset later today still reports 1 day remaining. Negative once passed.
 */
export function daysUntil(target: DateInput, now: Date = systemClock()): number {
  const diff = toDate(target).getTime() - now.getTime();
  return diff > 0 ? Math.ceil(diff / MS_PER_DAY) : Math.floor(diff / MS_PER_DAY);
}

export function isPast(target: DateInput, now: Date = systemClock()): boolean {
  return toDate(target).getTime() <= now.getTime();
}

export function addDays(input: DateInput, days: number): Date {
  return new Date(toDate(input).getTime() + days * MS_PER_DAY);
}

export function compareDates(a: DateInput, b: DateInput): number {
  return toDate(a).getTime() - toDate(b).getTime();
}

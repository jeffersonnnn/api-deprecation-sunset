/**
 * Centralized date utilities used by policy normalization and header
 * formatting. Keeping these in one place guarantees that every module
 * interprets user-supplied dates identically.
 */

export type DateInput = Date | string | number;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class InvalidDateError extends Error {
  constructor(
    public readonly field: string,
    public readonly value: unknown,
  ) {
    super(`Invalid date for "${field}": ${String(value)}`);
    this.name = 'InvalidDateError';
  }
}

/**
 * Parse a user-provided date into a Date instance.
 * Numbers are interpreted as milliseconds since the Unix epoch.
 */
export function parseDate(value: DateInput, field = 'date'): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new InvalidDateError(field, value);
  }
  return date;
}

/** RFC 7231 IMF-fixdate, as required by the Sunset header (RFC 8594). */
export function toHttpDate(date: Date): string {
  return date.toUTCString();
}

/**
 * RFC 9651 structured-field Date ("@<unix-seconds>"), as used by the
 * Deprecation header defined in RFC 9745.
 */
export function toStructuredDate(date: Date): string {
  return `@${Math.floor(date.getTime() / 1000)}`;
}

/**
 * Whole days remaining until `target` relative to `now`.
 * Negative values indicate the target is in the past.
 */
export function daysUntil(target: Date, now: Date = new Date()): number {
  const diff = target.getTime() - now.getTime();
  return diff >= 0 ? Math.ceil(diff / MS_PER_DAY) : Math.floor(diff / MS_PER_DAY);
}

export function isPast(target: Date, now: Date = new Date()): boolean {
  return target.getTime() <= now.getTime();
}

/**
 * Date helpers used by policy evaluation and header generation.
 *
 * All parsing is normalised to UTC so that policies declared as
 * `"2025-07-01"` or `"2025-07-01T12:00"` resolve to the same instant
 * regardless of the host machine's timezone.
 */

export type DateInput = Date | string | number;

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;

function assertValid(date: Date, original: unknown): Date {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid date value: ${String(original)}`);
  }
  return date;
}

/**
 * Convert a user-supplied date into a `Date` instance.
 *
 * - `Date` instances are cloned so callers cannot mutate policy state.
 * - Numbers are treated as milliseconds since the Unix epoch.
 * - Date-only strings (`YYYY-MM-DD`) are midnight UTC.
 * - Datetime strings without an offset are interpreted as UTC rather than
 *   local time (previously these were parsed in the host timezone, which
 *   shifted sunset dates by several hours on non-UTC servers).
 */
export function toDate(input: DateInput): Date {
  if (input instanceof Date) {
    return assertValid(new Date(input.getTime()), input);
  }

  if (typeof input === 'number') {
    return assertValid(new Date(input), input);
  }

  const trimmed = input.trim();
  let normalized = trimmed;

  if (DATE_ONLY.test(trimmed)) {
    normalized = `${trimmed}T00:00:00Z`;
  } else if (NAIVE_DATETIME.test(trimmed)) {
    normalized = `${trimmed}Z`;
  }

  return assertValid(new Date(normalized), input);
}

/**
 * Format a date as an IMF-fixdate (RFC 9110 section 5.6.7), as required by
 * the `Sunset` header (RFC 8594).
 *
 * Example: `Tue, 01 Jul 2025 00:00:00 GMT`
 */
export function toHttpDate(input: DateInput): string {
  return toDate(input).toUTCString();
}

/**
 * Format a date as a Structured Field Date (RFC 9651), as required by the
 * `Deprecation` header (RFC 9745).
 *
 * Example: `@1751328000`
 */
export function toStructuredFieldDate(input: DateInput): string {
  const seconds = Math.floor(toDate(input).getTime() / 1000);
  return `@${seconds}`;
}

/**
 * Number of whole days remaining until `target`. Any partial day counts as
 * a remaining day, so a sunset later today reports `1` rather than `0`.
 * Returns `0` at the exact instant and negative values once passed.
 */
export function daysUntil(target: DateInput, now: DateInput = new Date()): number {
  const diff = toDate(target).getTime() - toDate(now).getTime();
  if (diff === 0) return 0;
  return diff > 0 ? Math.ceil(diff / MS_PER_DAY) : -Math.ceil(-diff / MS_PER_DAY);
}

/** Whether `target` is at or before `now`. */
export function isPast(target: DateInput, now: DateInput = new Date()): boolean {
  return toDate(target).getTime() <= toDate(now).getTime();
}

/**
 * Builders for the Deprecation (RFC 9745), Sunset (RFC 8594) and Link
 * (RFC 8288) response headers.
 */

import { getPolicyPhase, type DeprecationPolicy } from './policy';

/**
 * - `structured`: RFC 9745 structured-field date, e.g. `@1688169599`
 * - `http-date`:  legacy draft format, e.g. `Sun, 30 Jun 2024 23:59:59 GMT`
 * - `boolean`:    legacy draft format, always `true`
 */
export type DeprecationHeaderFormat = 'structured' | 'http-date' | 'boolean';

export interface HeaderOptions {
  deprecationFormat?: DeprecationHeaderFormat;
  /** Emit headers before `deprecatedAt` is reached (announces future deprecation). */
  announceScheduled?: boolean;
  /** Base URL used to resolve relative replacement/documentation paths. */
  baseUrl?: string;
  now?: Date;
}

export type DeprecationHeaders = Partial<Record<'Deprecation' | 'Sunset' | 'Link', string>>;

export function formatHttpDate(date: Date): string {
  return date.toUTCString();
}

export function formatStructuredDate(date: Date): string {
  return `@${Math.floor(date.getTime() / 1000)}`;
}

export function formatDeprecationValue(date: Date, format: DeprecationHeaderFormat): string {
  switch (format) {
    case 'structured':
      return formatStructuredDate(date);
    case 'http-date':
      return formatHttpDate(date);
    case 'boolean':
      return 'true';
  }
}

function resolveUrl(target: string, baseUrl?: string): string {
  if (!baseUrl || !target.startsWith('/')) return target;
  try {
    return new URL(target, baseUrl).toString();
  } catch {
    return target;
  }
}

export interface LinkEntry {
  href: string;
  rel: string;
  type?: string;
}

export function formatLink(entry: LinkEntry): string {
  let value = `<${entry.href}>; rel="${entry.rel}"`;
  if (entry.type) value += `; type="${entry.type}"`;
  return value;
}

/**
 * Append link values to an existing Link header without duplicating entries.
 */
export function mergeLinkHeader(existing: string | string[] | undefined, additions: string[]): string {
  const current = (Array.isArray(existing) ? existing.join(', ') : existing ?? '')
    .split(/,(?=\s*<)/)
    .map((v) => v.trim())
    .filter(Boolean);
  for (const value of additions) {
    if (!current.includes(value)) current.push(value);
  }
  return current.join(', ');
}

export function buildLinks(policy: DeprecationPolicy, baseUrl?: string): LinkEntry[] {
  const links: LinkEntry[] = [];
  if (policy.replacement) {
    links.push({ href: resolveUrl(policy.replacement, baseUrl), rel: 'successor-version' });
  }
  if (policy.documentation) {
    const href = resolveUrl(policy.documentation, baseUrl);
    links.push({ href, rel: 'deprecation', type: 'text/html' });
    if (policy.sunsetAt) links.push({ href, rel: 'sunset', type: 'text/html' });
  }
  return links;
}

/**
 * Compute the headers that should be attached to a response for the given
 * policy. Returns an empty object when nothing should be emitted.
 */
export function buildDeprecationHeaders(
  policy: DeprecationPolicy,
  options: HeaderOptions = {},
): DeprecationHeaders {
  const { deprecationFormat = 'structured', announceScheduled = true, baseUrl, now = new Date() } = options;
  const phase = getPolicyPhase(policy, now);

  if (phase === 'scheduled' && !announceScheduled) return {};

  const headers: DeprecationHeaders = {
    Deprecation: formatDeprecationValue(policy.deprecatedAt, deprecationFormat),
  };

  if (policy.sunsetAt) {
    headers.Sunset = formatHttpDate(policy.sunsetAt);
  }

  const links = buildLinks(policy, baseUrl);
  if (links.length > 0) {
    headers.Link = links.map(formatLink).join(', ');
  }

  return headers;
}

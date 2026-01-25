import type { DeprecationLink, NormalizedPolicy } from './policy';
import { toHttpDate, toStructuredDate } from './time';

export const DEPRECATION_HEADER = 'Deprecation';
export const SUNSET_HEADER = 'Sunset';
export const LINK_HEADER = 'Link';

export type DeprecationHeaders = Partial<
  Record<typeof DEPRECATION_HEADER | typeof SUNSET_HEADER | typeof LINK_HEADER, string>
>;

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Serialize a single link into RFC 8288 format. */
export function formatLink(link: DeprecationLink): string {
  const params = [`rel=${quote(link.rel ?? 'related')}`];
  if (link.type) params.push(`type=${quote(link.type)}`);
  if (link.title) params.push(`title=${quote(link.title)}`);
  return `<${link.href}>; ${params.join('; ')}`;
}

export function formatLinkHeader(links: readonly DeprecationLink[]): string | undefined {
  return links.length > 0 ? links.map(formatLink).join(', ') : undefined;
}

/**
 * Compute the deprecation-related response headers for a normalized policy.
 * This is a pure function: it performs no I/O and no date parsing.
 */
export function buildDeprecationHeaders(policy: NormalizedPolicy): DeprecationHeaders {
  const headers: DeprecationHeaders = {};

  if (policy.deprecatedAt === true) {
    headers[DEPRECATION_HEADER] = 'true';
  } else if (policy.deprecatedAt) {
    headers[DEPRECATION_HEADER] = toStructuredDate(policy.deprecatedAt);
  }

  if (policy.sunsetAt) {
    headers[SUNSET_HEADER] = toHttpDate(policy.sunsetAt);
  }

  const link = formatLinkHeader(policy.links);
  if (link) headers[LINK_HEADER] = link;

  return headers;
}

export type HeaderSetter = (name: string, value: string) => void;
export type HeaderGetter = (name: string) => string | string[] | number | undefined;

/**
 * Write headers through a framework-agnostic setter. An existing Link
 * header is preserved and extended rather than overwritten.
 */
export function applyDeprecationHeaders(
  headers: DeprecationHeaders,
  set: HeaderSetter,
  get?: HeaderGetter,
): void {
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;

    if (name === LINK_HEADER && get) {
      const existing = get(LINK_HEADER);
      const prior = Array.isArray(existing) ? existing.join(', ') : existing?.toString();
      set(name, prior ? `${prior}, ${value}` : value);
      continue;
    }

    set(name, value);
  }
}

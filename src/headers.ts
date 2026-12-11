import { type DateInput, toHttpDate, toStructuredFieldDate } from './time';

export interface LinkRelation {
  href: string;
  rel: string;
  type?: string;
  title?: string;
}

/**
 * The subset of a deprecation policy needed to compute response headers.
 * Kept structural so any policy shape exposing these fields is accepted.
 */
export interface HeaderPolicy {
  /** When the endpoint was (or will be) deprecated. `true` means "already deprecated, date unknown". */
  deprecatedAt?: DateInput | boolean;
  /** When the endpoint stops working. */
  sunsetAt?: DateInput;
  /** URL of the replacement endpoint. */
  replacement?: string;
  /** URL of migration documentation. */
  documentation?: string;
  /** Additional link relations to advertise. */
  links?: LinkRelation[];
}

export interface DeprecationHeaders {
  Deprecation?: string;
  Sunset?: string;
  Link?: string;
}

export interface BuildHeaderOptions {
  /** Reference time used when `deprecatedAt` is `true`. Defaults to now. */
  now?: Date;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function formatLink(link: LinkRelation): string {
  const parts = [`<${link.href}>`, `rel=${quote(link.rel)}`];
  if (link.type) parts.push(`type=${quote(link.type)}`);
  if (link.title) parts.push(`title=${quote(link.title)}`);
  return parts.join('; ');
}

/**
 * Combine an existing `Link` header value with new link values without
 * clobbering links set by upstream middleware. Duplicate entries are dropped.
 */
export function mergeLinkHeader(
  existing: string | string[] | undefined,
  additions: string[],
): string | undefined {
  const current = (Array.isArray(existing) ? existing : existing ? [existing] : [])
    .flatMap((value) => value.split(/,(?=\s*<)/))
    .map((value) => value.trim())
    .filter(Boolean);

  const seen = new Set(current);
  for (const value of additions) {
    if (!seen.has(value)) {
      seen.add(value);
      current.push(value);
    }
  }

  return current.length > 0 ? current.join(', ') : undefined;
}

export function collectLinks(policy: HeaderPolicy): LinkRelation[] {
  const links: LinkRelation[] = [];
  if (policy.replacement) {
    links.push({ href: policy.replacement, rel: 'successor-version' });
  }
  if (policy.documentation) {
    // RFC 9745 section 3 defines rel="deprecation" for deprecation docs;
    // RFC 8594 section 6 defines rel="sunset" for sunset information.
    links.push({ href: policy.documentation, rel: 'deprecation', type: 'text/html' });
    if (policy.sunsetAt !== undefined) {
      links.push({ href: policy.documentation, rel: 'sunset', type: 'text/html' });
    }
  }
  if (policy.links) {
    links.push(...policy.links);
  }
  return links;
}

/**
 * Compute the Deprecation, Sunset and Link headers for a policy.
 *
 * - `Deprecation` uses the RFC 9745 Structured Field Date form (`@<seconds>`).
 *   Earlier versions emitted an HTTP-date or the literal `true` from the
 *   pre-RFC draft, which strict clients reject.
 * - `Sunset` uses an IMF-fixdate per RFC 8594.
 */
export function buildDeprecationHeaders(
  policy: HeaderPolicy,
  options: BuildHeaderOptions = {},
): DeprecationHeaders {
  const headers: DeprecationHeaders = {};

  if (policy.deprecatedAt === true) {
    headers.Deprecation = toStructuredFieldDate(options.now ?? new Date());
  } else if (policy.deprecatedAt !== undefined && policy.deprecatedAt !== false) {
    headers.Deprecation = toStructuredFieldDate(policy.deprecatedAt);
  }

  if (policy.sunsetAt !== undefined) {
    headers.Sunset = toHttpDate(policy.sunsetAt);
  }

  const links = collectLinks(policy).map(formatLink);
  if (links.length > 0) {
    headers.Link = links.join(', ');
  }

  return headers;
}

/**
 * Apply computed headers through a framework-agnostic getter/setter pair,
 * merging `Link` with any value already present on the response.
 */
export function applyDeprecationHeaders(
  headers: DeprecationHeaders,
  getHeader: (name: string) => string | string[] | undefined,
  setHeader: (name: string, value: string) => void,
): void {
  if (headers.Deprecation) setHeader('Deprecation', headers.Deprecation);
  if (headers.Sunset) setHeader('Sunset', headers.Sunset);
  if (headers.Link) {
    const additions = headers.Link.split(/,(?=\s*<)/).map((v) => v.trim());
    const merged = mergeLinkHeader(getHeader('Link'), additions);
    if (merged) setHeader('Link', merged);
  }
}

import { type DateInput, compareDates, toDate, toHttpDate, toStructuredDate } from './time';

export const HEADER_NAMES = {
  deprecation: 'Deprecation',
  sunset: 'Sunset',
  link: 'Link',
} as const;

export type HeaderName = (typeof HEADER_NAMES)[keyof typeof HEADER_NAMES];

export type DeprecationHeaders = Partial<Record<HeaderName, string>>;

export interface LinkRelation {
  href: string;
  rel: string;
  type?: string;
  title?: string;
}

export interface DeprecationHeaderInput {
  /** When the endpoint was deprecated. `true` marks it deprecated without a date. */
  deprecatedAt?: DateInput | true;
  /** When the endpoint stops being served. */
  sunset?: DateInput;
  /** URL of the replacement endpoint or API version. */
  replacement?: string;
  /** URL of migration documentation or the deprecation notice. */
  documentation?: string;
  /** Additional custom link relations. */
  links?: LinkRelation[];
}

export interface HeaderBuildOptions {
  /**
   * - `structured`: RFC 9745 form (`@<unix-seconds>`), the default.
   * - `http-date`: legacy draft form using an IMF-fixdate.
   */
  deprecationFormat?: 'structured' | 'http-date';
}

function formatDeprecation(
  value: DateInput | true,
  format: NonNullable<HeaderBuildOptions['deprecationFormat']>,
): string {
  if (value === true) return format === 'structured' ? '?1' : 'true';
  return format === 'structured' ? toStructuredDate(value) : toHttpDate(value);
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

/** Collect all link relations implied by the input, in a stable order. */
export function collectLinks(input: DeprecationHeaderInput): LinkRelation[] {
  const links: LinkRelation[] = [];
  if (input.replacement) {
    links.push({ href: input.replacement, rel: 'successor-version' });
  }
  if (input.documentation) {
    links.push({ href: input.documentation, rel: 'deprecation', type: 'text/html' });
  }
  if (input.links) links.push(...input.links);
  return links;
}

/**
 * Merge a new Link header value into an existing one, skipping entries that
 * are already present so repeated middleware passes stay idempotent.
 */
export function mergeLinkHeader(existing: string | undefined, addition: string): string {
  if (!existing) return addition;
  if (!addition) return existing;
  const seen = new Set(existing.split(/,\s*(?=<)/).map((s) => s.trim()));
  const extra = addition
    .split(/,\s*(?=<)/)
    .map((s) => s.trim())
    .filter((s) => s && !seen.has(s));
  return extra.length ? `${existing}, ${extra.join(', ')}` : existing;
}

export function buildDeprecationHeaders(
  input: DeprecationHeaderInput,
  options: HeaderBuildOptions = {},
): DeprecationHeaders {
  const format = options.deprecationFormat ?? 'structured';
  const headers: DeprecationHeaders = {};

  if (input.deprecatedAt !== undefined) {
    headers[HEADER_NAMES.deprecation] = formatDeprecation(input.deprecatedAt, format);
  }

  if (input.sunset !== undefined) {
    const sunset = toDate(input.sunset, 'sunset date');
    if (input.deprecatedAt !== undefined && input.deprecatedAt !== true) {
      if (compareDates(sunset, input.deprecatedAt) < 0) {
        throw new RangeError('Sunset date must not precede the deprecation date');
      }
    }
    headers[HEADER_NAMES.sunset] = toHttpDate(sunset);
  }

  const links = collectLinks(input);
  if (links.length > 0) {
    headers[HEADER_NAMES.link] = links.map(formatLink).join(', ');
  }

  return headers;
}

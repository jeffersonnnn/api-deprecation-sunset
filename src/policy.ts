import { parseDate, type DateInput } from './time';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface DeprecationLink {
  href: string;
  rel?: string;
  type?: string;
  title?: string;
}

/** User-facing, declarative policy configuration. */
export interface DeprecationPolicy {
  /** Stable identifier used for tracking and reporting. Derived from route if omitted. */
  id?: string;
  /** Express-style path ("/v1/users/:id", "/v1/*") or a RegExp. */
  route: string | RegExp;
  /** Restrict the policy to specific methods. Defaults to all methods. */
  methods?: readonly HttpMethod[];
  /** Optional API version label this policy belongs to. */
  version?: string;
  /** When the endpoint was (or will be) deprecated. `true` means deprecated with no known date. */
  deprecatedAt?: DateInput | true;
  /** When the endpoint will stop functioning. */
  sunsetAt?: DateInput;
  /** Successor endpoint, emitted as a `successor-version` link. */
  replacement?: string | DeprecationLink;
  /** Human-readable migration guide, emitted as a `deprecation` link. */
  documentation?: string;
  /** Additional links to emit in the Link header. */
  links?: readonly DeprecationLink[];
  /** Free-form migration notes surfaced in reports and hooks. */
  migrationNotes?: string;
}

/** Internal, pre-computed representation used on the hot path. */
export interface NormalizedPolicy {
  readonly id: string;
  readonly route: string | RegExp;
  readonly methods: ReadonlySet<HttpMethod> | null;
  readonly version?: string;
  readonly deprecatedAt: Date | true | null;
  readonly sunsetAt: Date | null;
  readonly links: readonly DeprecationLink[];
  readonly migrationNotes?: string;
  readonly matches: (method: string, path: string) => boolean;
}

export class PolicyValidationError extends Error {
  constructor(
    public readonly policyId: string,
    message: string,
  ) {
    super(`Invalid deprecation policy "${policyId}": ${message}`);
    this.name = 'PolicyValidationError';
  }
}

function escapeRegExp(input: string): string {
  return input.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/** Compile an Express-style route pattern into an anchored RegExp. */
export function compileRoute(route: string | RegExp): RegExp {
  if (route instanceof RegExp) return route;

  const normalized = route.length > 1 ? route.replace(/\/+$/, '') : route;
  const source = normalized
    .split('/')
    .map((segment) => {
      if (segment === '*') return '.*';
      if (segment.startsWith(':')) return '[^/]+';
      return escapeRegExp(segment);
    })
    .join('/');

  return new RegExp(`^${source}/?$`);
}

function toLink(value: string | DeprecationLink, rel: string): DeprecationLink {
  return typeof value === 'string' ? { href: value, rel } : { rel, ...value };
}

/**
 * Validate and pre-compute a policy so request handling never has to
 * re-parse dates or re-compile route patterns.
 */
export function normalizePolicy(policy: DeprecationPolicy): NormalizedPolicy {
  const id = policy.id ?? (typeof policy.route === 'string' ? policy.route : policy.route.source);

  const deprecatedAt =
    policy.deprecatedAt === undefined
      ? null
      : policy.deprecatedAt === true
        ? true
        : parseDate(policy.deprecatedAt, `${id}.deprecatedAt`);

  const sunsetAt = policy.sunsetAt === undefined ? null : parseDate(policy.sunsetAt, `${id}.sunsetAt`);

  if (deprecatedAt === null && sunsetAt === null) {
    throw new PolicyValidationError(id, 'at least one of "deprecatedAt" or "sunsetAt" is required');
  }

  if (deprecatedAt instanceof Date && sunsetAt && sunsetAt.getTime() < deprecatedAt.getTime()) {
    throw new PolicyValidationError(id, '"sunsetAt" must not be earlier than "deprecatedAt"');
  }

  const links: DeprecationLink[] = [];
  if (policy.replacement) links.push(toLink(policy.replacement, 'successor-version'));
  if (policy.documentation) links.push(toLink(policy.documentation, 'deprecation'));
  if (policy.links) links.push(...policy.links.map((link) => ({ rel: 'related', ...link })));

  const methods = policy.methods?.length
    ? new Set<HttpMethod>(policy.methods.map((m) => m.toUpperCase() as HttpMethod))
    : null;
  const pattern = compileRoute(policy.route);

  return Object.freeze({
    id,
    route: policy.route,
    methods,
    version: policy.version,
    deprecatedAt,
    sunsetAt,
    links: Object.freeze(links),
    migrationNotes: policy.migrationNotes,
    matches(method: string, path: string): boolean {
      if (methods && !methods.has(method.toUpperCase() as HttpMethod)) return false;
      return pattern.test(path);
    },
  });
}

/** Identity-typed helper that validates a policy at definition time. */
export function definePolicy<const P extends DeprecationPolicy>(policy: P): NormalizedPolicy {
  return normalizePolicy(policy);
}

export interface PolicyRegistry {
  readonly policies: readonly NormalizedPolicy[];
  match(method: string, path: string): NormalizedPolicy | undefined;
  get(id: string): NormalizedPolicy | undefined;
}

/**
 * Build a registry from raw or already-normalized policies.
 * Policies are matched in declaration order; the first match wins.
 */
export function createPolicyRegistry(
  input: ReadonlyArray<DeprecationPolicy | NormalizedPolicy>,
): PolicyRegistry {
  const policies = input.map((p) => ('matches' in p ? p : normalizePolicy(p)));
  const byId = new Map<string, NormalizedPolicy>();

  for (const policy of policies) {
    if (byId.has(policy.id)) {
      throw new PolicyValidationError(policy.id, 'duplicate policy id');
    }
    byId.set(policy.id, policy);
  }

  return {
    policies,
    match(method, path) {
      const cleanPath = path.split('?')[0] ?? path;
      return policies.find((policy) => policy.matches(method, cleanPath));
    },
    get(id) {
      return byId.get(id);
    },
  };
}

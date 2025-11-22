/**
 * Declarative deprecation policies.
 *
 * A policy describes a single deprecated route (or group of routes) along with
 * its lifecycle dates, a replacement link and optional migration notes.
 */

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

export type DateInput = Date | string | number;

export interface RouteMatcher {
  /** HTTP method(s) to match. Omit to match any method. */
  method?: HttpMethod | HttpMethod[];
  /**
   * Path pattern. Strings support `:param` segments and a trailing `*`
   * wildcard (e.g. `/v1/users/:id`, `/v1/*`). RegExps are used as-is.
   */
  path: string | RegExp;
  /** Optional API version identifier this policy applies to. */
  version?: string;
}

export interface DeprecationPolicyInput {
  /** Stable identifier used for tracking and reporting. */
  id: string;
  match: RouteMatcher;
  /** When the endpoint was (or will be) marked deprecated. */
  deprecatedAt: DateInput;
  /** When the endpoint will stop working. */
  sunsetAt?: DateInput;
  /** URL of the replacement endpoint or successor version. */
  replacement?: string;
  /** URL of human-readable deprecation documentation. */
  documentation?: string;
  /** Free-form migration notes, surfaced in reports and hooks. */
  migrationNotes?: string;
  /** Arbitrary metadata attached to the policy. */
  meta?: Record<string, unknown>;
}

export interface DeprecationPolicy {
  readonly id: string;
  readonly methods: ReadonlySet<HttpMethod> | null;
  readonly pattern: RegExp;
  readonly rawPath: string | RegExp;
  readonly version?: string;
  readonly deprecatedAt: Date;
  readonly sunsetAt?: Date;
  readonly replacement?: string;
  readonly documentation?: string;
  readonly migrationNotes?: string;
  readonly meta: Readonly<Record<string, unknown>>;
}

export class PolicyValidationError extends Error {
  constructor(
    public readonly policyId: string,
    message: string,
  ) {
    super(`[policy:${policyId}] ${message}`);
    this.name = 'PolicyValidationError';
  }
}

export function toDate(input: DateInput, policyId: string, field: string): Date {
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new PolicyValidationError(policyId, `invalid date for "${field}": ${String(input)}`);
  }
  return date;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a path pattern into an anchored RegExp.
 */
export function compilePath(path: string | RegExp): RegExp {
  if (path instanceof RegExp) return path;

  let normalized = path.trim();
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  if (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);

  const segments = normalized.split('/').slice(1);
  let source = '';
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const isLast = i === segments.length - 1;
    if (segment === '*' && isLast) {
      source += '(?:/.*)?';
      continue;
    }
    if (segment.startsWith(':')) {
      source += '/[^/]+';
      continue;
    }
    source += `/${escapeRegExp(segment).replace(/\*/g, '[^/]*')}`;
  }

  if (source === '') source = '/';
  return new RegExp(`^${source}/?$`);
}

function isValidUrl(value: string): boolean {
  if (value.startsWith('/')) return true;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate and normalize a policy definition.
 */
export function definePolicy(input: DeprecationPolicyInput): DeprecationPolicy {
  const { id } = input;
  if (!id || typeof id !== 'string') {
    throw new PolicyValidationError(String(id), 'policy id must be a non-empty string');
  }

  const deprecatedAt = toDate(input.deprecatedAt, id, 'deprecatedAt');
  const sunsetAt = input.sunsetAt !== undefined ? toDate(input.sunsetAt, id, 'sunsetAt') : undefined;

  if (sunsetAt && sunsetAt.getTime() < deprecatedAt.getTime()) {
    throw new PolicyValidationError(id, 'sunsetAt must not be earlier than deprecatedAt');
  }

  for (const field of ['replacement', 'documentation'] as const) {
    const value = input[field];
    if (value !== undefined && !isValidUrl(value)) {
      throw new PolicyValidationError(id, `"${field}" must be an absolute URL or absolute path`);
    }
  }

  const methods = input.match.method
    ? new Set(
        (Array.isArray(input.match.method) ? input.match.method : [input.match.method]).map(
          (m) => m.toUpperCase() as HttpMethod,
        ),
      )
    : null;

  return Object.freeze({
    id,
    methods,
    pattern: compilePath(input.match.path),
    rawPath: input.match.path,
    version: input.match.version,
    deprecatedAt,
    sunsetAt,
    replacement: input.replacement,
    documentation: input.documentation,
    migrationNotes: input.migrationNotes,
    meta: Object.freeze({ ...(input.meta ?? {}) }),
  });
}

export interface MatchRequest {
  method: string;
  path: string;
  version?: string;
}

/**
 * Holds a set of policies and resolves which one applies to a request.
 * Policies are evaluated in registration order; the first match wins.
 */
export class PolicyRegistry {
  private readonly policies: DeprecationPolicy[] = [];
  private readonly ids = new Set<string>();

  constructor(inputs: Array<DeprecationPolicyInput | DeprecationPolicy> = []) {
    for (const input of inputs) this.register(input);
  }

  register(input: DeprecationPolicyInput | DeprecationPolicy): DeprecationPolicy {
    const policy = 'pattern' in input ? input : definePolicy(input);
    if (this.ids.has(policy.id)) {
      throw new PolicyValidationError(policy.id, 'duplicate policy id');
    }
    this.ids.add(policy.id);
    this.policies.push(policy);
    return policy;
  }

  get(id: string): DeprecationPolicy | undefined {
    return this.policies.find((p) => p.id === id);
  }

  list(): readonly DeprecationPolicy[] {
    return this.policies;
  }

  match(req: MatchRequest): DeprecationPolicy | undefined {
    const method = req.method.toUpperCase() as HttpMethod;
    const path = req.path.split('?')[0] || '/';
    for (const policy of this.policies) {
      if (policy.methods && !policy.methods.has(method)) continue;
      if (policy.version !== undefined && policy.version !== req.version) continue;
      if (policy.pattern.test(path)) return policy;
    }
    return undefined;
  }
}

/** Lifecycle phase of a policy at a given instant. */
export type PolicyPhase = 'scheduled' | 'deprecated' | 'sunset';

export function getPolicyPhase(policy: DeprecationPolicy, now: Date = new Date()): PolicyPhase {
  const t = now.getTime();
  if (policy.sunsetAt && t >= policy.sunsetAt.getTime()) return 'sunset';
  if (t >= policy.deprecatedAt.getTime()) return 'deprecated';
  return 'scheduled';
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days remaining until sunset (negative once past). Undefined if no sunset. */
export function daysUntilSunset(policy: DeprecationPolicy, now: Date = new Date()): number | undefined {
  if (!policy.sunsetAt) return undefined;
  return Math.ceil((policy.sunsetAt.getTime() - now.getTime()) / DAY_MS);
}

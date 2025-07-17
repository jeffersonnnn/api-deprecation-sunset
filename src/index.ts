/**
 * api-deprecation-sunset
 *
 * Core deprecation lifecycle engine. This module is framework-agnostic.
 * Adapters translate a framework's request and response objects into
 * `RequestInfo` and apply the returned `Decision`.
 *
 * Header references:
 *  - Sunset:      RFC 8594 (HTTP-date)
 *  - Deprecation: RFC 9745 (structured date, e.g. "@1704067200")
 *  - Link:        rel="deprecation", rel="sunset", rel="successor-version"
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export type DateInput = Date | string | number;

export interface BrownoutWindow {
  start: DateInput;
  end: DateInput;
}

export interface BrownoutConfig {
  /** Status code returned during a brownout. Defaults to 503. */
  status?: 410 | 503;
  /** Number of days before sunset in which the failure rate ramps up. */
  rampDays?: number;
  /** Maximum failure percentage (0-100), reached on the sunset date. */
  maxPercentage?: number;
  /** Fixed windows during which every request is browned out. */
  windows?: BrownoutWindow[];
  /** Custom message included in the brownout response body. */
  message?: string;
}

export interface DeprecationPolicy<Route extends string = string> {
  /** Route pattern. Supports `:param` segments and a trailing `*`. */
  route: Route;
  /** Restrict the policy to specific methods. Matches all methods if omitted. */
  methods?: readonly HttpMethod[];
  deprecatedAt: DateInput;
  sunsetAt: DateInput;
  /** URL of the replacement endpoint (rel="successor-version"). */
  replacement?: string;
  /** URL of the migration guide (rel="deprecation"). */
  docs?: string;
  /** Free-form migration notes, surfaced in error bodies and reports. */
  notes?: string;
  brownout?: BrownoutConfig;
  /** Return 410 Gone after the sunset date. Defaults to true. */
  enforceSunset?: boolean;
}

export interface RequestInfo {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
}

export type ConsumerIdentifier = (req: RequestInfo) => string | undefined;

export interface UsageRecord {
  route: string;
  consumer: string;
  count: number;
  firstSeen: Date;
  lastSeen: Date;
}

/** Pluggable storage contract. Redis and SQLite adapters implement this too. */
export interface UsageStore {
  increment(route: string, consumer: string, at: Date): Promise<void>;
  list(route?: string): Promise<UsageRecord[]>;
}

export class MemoryUsageStore implements UsageStore {
  private readonly records = new Map<string, UsageRecord>();

  async increment(route: string, consumer: string, at: Date): Promise<void> {
    const key = `${route}\u0000${consumer}`;
    const existing = this.records.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastSeen = at;
    } else {
      this.records.set(key, { route, consumer, count: 1, firstSeen: at, lastSeen: at });
    }
  }

  async list(route?: string): Promise<UsageRecord[]> {
    const all = [...this.records.values()].map((r) => ({ ...r }));
    return route ? all.filter((r) => r.route === route) : all;
  }
}

export type DeprecationEvent =
  | { type: 'hit'; policy: DeprecationPolicy; consumer: string; at: Date }
  | { type: 'milestone'; policy: DeprecationPolicy; consumer: string; daysRemaining: number; at: Date }
  | { type: 'brownout'; policy: DeprecationPolicy; consumer: string; status: number; at: Date }
  | { type: 'sunset'; policy: DeprecationPolicy; consumer: string; at: Date };

export type DeprecationListener = (event: DeprecationEvent) => void | Promise<void>;

export interface ManagerOptions {
  policies: readonly DeprecationPolicy[];
  store?: UsageStore;
  /** Resolve a consumer identity. Falls back to the user agent. */
  identify?: ConsumerIdentifier;
  /** Days-remaining thresholds that trigger a one-time `milestone` event. */
  milestones?: number[];
  /** Injectable clock and RNG, which make tests deterministic. */
  now?: () => Date;
  random?: () => number;
}

export interface Decision {
  policy: DeprecationPolicy;
  headers: Record<string, string>;
  /** Present when the request should be rejected instead of handled. */
  block?: { status: number; body: Record<string, unknown> };
}

export interface ReportRow {
  route: string;
  sunsetAt: string;
  daysRemaining: number;
  totalCalls: number;
  topConsumers: { consumer: string; count: number; lastSeen: string }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Identity helper that preserves literal route types for full inference.
 * The policies stay plain data, but editors can autocomplete route strings.
 */
export function definePolicies<const T extends readonly DeprecationPolicy[]>(policies: T): T {
  return policies;
}

function toDate(input: DateInput): Date {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date in deprecation policy: ${String(input)}`);
  }
  return d;
}

function compileRoute(route: string): RegExp {
  const pattern = route
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) return '[^/]+';
      if (seg === '*') return '.*';
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${pattern}/?$`);
}

interface CompiledPolicy {
  policy: DeprecationPolicy;
  matcher: RegExp;
  deprecatedAt: Date;
  sunsetAt: Date;
}

export class DeprecationManager {
  private readonly compiled: CompiledPolicy[];
  private readonly store: UsageStore;
  private readonly identify: ConsumerIdentifier;
  private readonly milestones: number[];
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly listeners = new Set<DeprecationListener>();
  private readonly emittedMilestones = new Set<string>();

  constructor(options: ManagerOptions) {
    this.compiled = options.policies.map((policy) => {
      const deprecatedAt = toDate(policy.deprecatedAt);
      const sunsetAt = toDate(policy.sunsetAt);
      if (sunsetAt < deprecatedAt) {
        throw new Error(`Policy ${policy.route}: sunsetAt must be after deprecatedAt`);
      }
      return { policy, matcher: compileRoute(policy.route), deprecatedAt, sunsetAt };
    });
    this.store = options.store ?? new MemoryUsageStore();
    this.identify = options.identify ?? ((req) => headerValue(req.headers['user-agent']));
    this.milestones = [...(options.milestones ?? [30, 7, 1])].sort((a, b) => a - b);
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  /** Subscribe to lifecycle events. Returns an unsubscribe function. */
  on(listener: DeprecationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Evaluate a request. Returns undefined when no policy applies. */
  async evaluate(req: RequestInfo): Promise<Decision | undefined> {
    const path = req.path.split('?')[0];
    const method = req.method.toUpperCase();
    const match = this.compiled.find(
      (c) => c.matcher.test(path) && (!c.policy.methods || c.policy.methods.includes(method as HttpMethod)),
    );
    if (!match) return undefined;

    const at = this.now();
    const consumer = this.identify(req) ?? 'anonymous';
    const { policy } = match;

    await this.store.increment(policy.route, consumer, at);
    await this.emit({ type: 'hit', policy, consumer, at });

    const daysRemaining = Math.ceil((match.sunsetAt.getTime() - at.getTime()) / DAY_MS);
    await this.checkMilestones(policy, consumer, daysRemaining, at);

    const decision: Decision = { policy, headers: this.buildHeaders(match) };

    if (at >= match.sunsetAt && policy.enforceSunset !== false) {
      decision.block = { status: 410, body: this.errorBody(policy, 'This endpoint has been sunset.') };
      await this.emit({ type: 'sunset', policy, consumer, at });
      return decision;
    }

    const brownoutStatus = this.brownoutStatus(match, at);
    if (brownoutStatus) {
      const message = policy.brownout?.message ?? 'Scheduled brownout: this endpoint is deprecated and will be removed.';
      decision.block = { status: brownoutStatus, body: this.errorBody(policy, message) };
      if (brownoutStatus === 503) {
        decision.headers['Retry-After'] = '60';
      }
      await this.emit({ type: 'brownout', policy, consumer, status: brownoutStatus, at });
    }

    return decision;
  }

  /** Build the data behind the CLI report: every policy with its top consumers. */
  async generateReport(options: { topConsumers?: number } = {}): Promise<ReportRow[]> {
    const limit = options.topConsumers ?? 5;
    const at = this.now();
    const rows: ReportRow[] = [];
    for (const c of this.compiled) {
      const usage = await this.store.list(c.policy.route);
      usage.sort((a, b) => b.count - a.count);
      rows.push({
        route: c.policy.route,
        sunsetAt: c.sunsetAt.toISOString(),
        daysRemaining: Math.ceil((c.sunsetAt.getTime() - at.getTime()) / DAY_MS),
        totalCalls: usage.reduce((sum, r) => sum + r.count, 0),
        topConsumers: usage.slice(0, limit).map((r) => ({
          consumer: r.consumer,
          count: r.count,
          lastSeen: r.lastSeen.toISOString(),
        })),
      });
    }
    return rows.sort((a, b) => a.daysRemaining - b.daysRemaining);
  }

  private buildHeaders(c: CompiledPolicy): Record<string, string> {
    const headers: Record<string, string> = {
      Deprecation: `@${Math.floor(c.deprecatedAt.getTime() / 1000)}`,
      Sunset: c.sunsetAt.toUTCString(),
    };
    const links: string[] = [];
    if (c.policy.replacement) links.push(`<${c.policy.replacement}>; rel="successor-version"`);
    if (c.policy.docs) {
      links.push(`<${c.policy.docs}>; rel="deprecation"`);
      links.push(`<${c.policy.docs}>; rel="sunset"`);
    }
    if (links.length > 0) headers.Link = links.join(', ');
    return headers;
  }

  private brownoutStatus(c: CompiledPolicy, at: Date): number | undefined {
    const cfg = c.policy.brownout;
    if (!cfg) return undefined;
    const status = cfg.status ?? 503;

    const inWindow = (cfg.windows ?? []).some((w) => at >= toDate(w.start) && at < toDate(w.end));
    if (inWindow) return status;

    if (cfg.rampDays && cfg.maxPercentage) {
      const msLeft = c.sunsetAt.getTime() - at.getTime();
      const rampMs = cfg.rampDays * DAY_MS;
      if (msLeft <= rampMs) {
        // Linear ramp from 0% at rampDays before sunset to maxPercentage at sunset.
        const progress = 1 - msLeft / rampMs;
        const percentage = Math.min(cfg.maxPercentage, 100) * progress;
        if (this.random() * 100 < percentage) return status;
      }
    }
    return undefined;
  }

  private async checkMilestones(
    policy: DeprecationPolicy,
    consumer: string,
    daysRemaining: number,
    at: Date,
  ): Promise<void> {
    // Only fire the tightest milestone crossed, and only once per policy.
    const crossed = this.milestones.find((m) => daysRemaining <= m);
    if (crossed === undefined) return;
    const key = `${policy.route}:${crossed}`;
    if (this.emittedMilestones.has(key)) return;
    this.emittedMilestones.add(key);
    await this.emit({ type: 'milestone', policy, consumer, daysRemaining, at });
  }

  private errorBody(policy: DeprecationPolicy, message: string): Record<string, unknown> {
    return {
      error: message,
      sunset: toDate(policy.sunsetAt).toISOString(),
      ...(policy.replacement && { replacement: policy.replacement }),
      ...(policy.docs && { docs: policy.docs }),
      ...(policy.notes && { notes: policy.notes }),
    };
  }

  private async emit(event: DeprecationEvent): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener(event);
      } catch {
        // Listener failures (e.g. webhook timeouts) must never break request handling.
      }
    }
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/* ------------------------------------------------------------------ */
/* Express adapter (structural types, so there is no express dependency) */
/* ------------------------------------------------------------------ */

interface ExpressLikeRequest {
  method: string;
  path?: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

interface ExpressLikeResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}

export function expressMiddleware(manager: DeprecationManager) {
  return (req: ExpressLikeRequest, res: ExpressLikeResponse, next: (err?: unknown) => void): void => {
    manager
      .evaluate({ method: req.method, path: req.path ?? req.url, headers: req.headers })
      .then((decision) => {
        if (!decision) return next();
        for (const [name, value] of Object.entries(decision.headers)) {
          res.setHeader(name, value);
        }
        if (decision.block) {
          res.statusCode = decision.block.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(decision.block.body));
          return;
        }
        next();
      })
      .catch(next);
  };
}

/**
 * Consumer usage tracking for deprecated routes.
 *
 * The tracker is framework-agnostic: adapters translate their native
 * request objects into a {@link RequestInfo} and call {@link UsageTracker.record}.
 * Persistence is delegated to a {@link UsageStore} implementation so that
 * memory, Redis, SQLite or custom backends can be swapped in.
 */

export type HeaderValue = string | string[] | undefined;

export interface RequestInfo {
  method: string;
  path: string;
  headers: Record<string, HeaderValue>;
  ip?: string;
}

export interface UsageRecord {
  routeId: string;
  consumerId: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
}

export interface UsageQuery {
  routeId?: string;
  /** Only include records seen at or after this timestamp (ms since epoch). */
  since?: number;
}

export interface UsageStore {
  increment(routeId: string, consumerId: string, at: number): Promise<void>;
  list(query?: UsageQuery): Promise<UsageRecord[]>;
  reset?(routeId?: string): Promise<void>;
  close?(): Promise<void>;
}

export type IdentifyFn = (req: RequestInfo) => string | undefined;

export type IdentifyStrategy =
  | { type: 'apiKey'; header?: string; hash?: boolean }
  | { type: 'userAgent' }
  | { type: 'ip' }
  | { type: 'custom'; identify: IdentifyFn };

export interface UsageTrackerOptions {
  store: UsageStore;
  /**
   * One or more strategies tried in order; the first that yields an id wins.
   * Defaults to `[{ type: 'apiKey' }, { type: 'userAgent' }]`.
   */
  identify?: IdentifyStrategy | IdentifyStrategy[];
  /** Fallback id when no strategy matches. Defaults to `"anonymous"`. */
  anonymousId?: string;
  /** Fraction (0..1] of requests to record. Defaults to 1. */
  sampleRate?: number;
  /** Called when the store throws; tracking never breaks the request. */
  onError?: (error: unknown) => void;
  /** Injectable random source, mainly for tests. */
  random?: () => number;
}

export interface UsageTracker {
  identify(req: RequestInfo): string;
  record(routeId: string, req: RequestInfo, now?: Date): Promise<string | undefined>;
  topConsumers(routeId: string, limit?: number, since?: Date): Promise<UsageRecord[]>;
  readonly store: UsageStore;
}

const DEFAULT_API_KEY_HEADER = 'x-api-key';
const MAX_ID_LENGTH = 256;

export function getHeader(headers: Record<string, HeaderValue>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== target) continue;
    const value = headers[key];
    if (Array.isArray(value)) return value[0];
    return value;
  }
  return undefined;
}

/**
 * FNV-1a 32-bit hash. Used to avoid persisting raw API keys while keeping
 * identifiers stable. Not cryptographic, and does not need to be.
 */
export function fingerprint(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function extractApiKey(req: RequestInfo, header: string): string | undefined {
  const direct = getHeader(req.headers, header);
  if (direct && direct.trim()) return direct.trim();
  const auth = getHeader(req.headers, 'authorization');
  if (auth) {
    const match = /^(?:Bearer|ApiKey)\s+(.+)$/i.exec(auth.trim());
    if (match && match[1]) return match[1];
  }
  return undefined;
}

function resolveStrategy(strategy: IdentifyStrategy): IdentifyFn {
  switch (strategy.type) {
    case 'apiKey': {
      const header = strategy.header ?? DEFAULT_API_KEY_HEADER;
      const hash = strategy.hash ?? true;
      return (req) => {
        const key = extractApiKey(req, header);
        if (!key) return undefined;
        return hash ? `key:${fingerprint(key)}` : `key:${key}`;
      };
    }
    case 'userAgent':
      return (req) => {
        const ua = getHeader(req.headers, 'user-agent');
        return ua && ua.trim() ? `ua:${ua.trim()}` : undefined;
      };
    case 'ip':
      return (req) => (req.ip ? `ip:${req.ip}` : undefined);
    case 'custom':
      return strategy.identify;
  }
}

function normalizeId(id: string): string {
  return id.length > MAX_ID_LENGTH ? id.slice(0, MAX_ID_LENGTH) : id;
}

export function createUsageTracker(options: UsageTrackerOptions): UsageTracker {
  const strategies = options.identify
    ? Array.isArray(options.identify)
      ? options.identify
      : [options.identify]
    : [{ type: 'apiKey' } as IdentifyStrategy, { type: 'userAgent' } as IdentifyStrategy];
  const resolvers = strategies.map(resolveStrategy);
  const anonymousId = options.anonymousId ?? 'anonymous';
  const sampleRate = options.sampleRate ?? 1;
  const random = options.random ?? Math.random;
  const onError = options.onError ?? (() => undefined);
  const { store } = options;

  if (!(sampleRate > 0 && sampleRate <= 1)) {
    throw new RangeError(`sampleRate must be in (0, 1], received ${sampleRate}`);
  }

  function identify(req: RequestInfo): string {
    for (const resolve of resolvers) {
      try {
        const id = resolve(req);
        if (id) return normalizeId(id);
      } catch (error) {
        onError(error);
      }
    }
    return anonymousId;
  }

  async function record(routeId: string, req: RequestInfo, now: Date = new Date()) {
    if (sampleRate < 1 && random() >= sampleRate) return undefined;
    const consumerId = identify(req);
    try {
      await store.increment(routeId, consumerId, now.getTime());
    } catch (error) {
      onError(error);
      return undefined;
    }
    return consumerId;
  }

  async function topConsumers(routeId: string, limit = 10, since?: Date) {
    const records = await store.list({ routeId, since: since?.getTime() });
    return records
      .sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen)
      .slice(0, Math.max(0, limit));
  }

  return { identify, record, topConsumers, store };
}

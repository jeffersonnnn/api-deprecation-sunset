import { MemoryStorage } from './storage/memory';
import type { StorageAdapter, UsageRecord } from './storage/types';

export type HeaderValue = string | string[] | undefined;

/** Minimal, framework-agnostic view of an incoming request. */
export interface TrackableRequest {
  method?: string;
  path?: string;
  headers: Record<string, HeaderValue>;
}

export type ConsumerIdentifier =
  | { type: 'apiKey'; header?: string }
  | { type: 'userAgent' }
  | { type: 'custom'; resolve: (req: TrackableRequest) => string | undefined };

export interface UsageTrackerOptions {
  /** Storage backend. Defaults to an in-memory store. */
  storage?: StorageAdapter;
  /** How to derive a consumer id from a request. Defaults to API key. */
  identifier?: ConsumerIdentifier;
  /** Id recorded when the identifier cannot be resolved. */
  anonymousId?: string;
  /** Clock override, primarily for tests. */
  now?: () => Date;
  /**
   * Called when the storage adapter throws. Tracking must never break
   * request handling, so errors are swallowed after this callback.
   */
  onError?: (error: unknown) => void;
}

const DEFAULT_API_KEY_HEADER = 'x-api-key';
const DEFAULT_ANONYMOUS_ID = 'anonymous';

export function readHeader(
  headers: Record<string, HeaderValue>,
  name: string
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    const first = Array.isArray(value) ? value[0] : value;
    const trimmed = first?.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

export function resolveConsumerId(
  req: TrackableRequest,
  identifier: ConsumerIdentifier
): string | undefined {
  switch (identifier.type) {
    case 'apiKey':
      return readHeader(req.headers, identifier.header ?? DEFAULT_API_KEY_HEADER);
    case 'userAgent':
      return readHeader(req.headers, 'user-agent');
    case 'custom': {
      const id = identifier.resolve(req);
      return id && id.trim() ? id.trim() : undefined;
    }
  }
}

export class UsageTracker {
  readonly storage: StorageAdapter;
  private readonly identifier: ConsumerIdentifier;
  private readonly anonymousId: string;
  private readonly now: () => Date;
  private readonly onError?: (error: unknown) => void;

  constructor(options: UsageTrackerOptions = {}) {
    this.storage = options.storage ?? new MemoryStorage();
    this.identifier = options.identifier ?? { type: 'apiKey' };
    this.anonymousId = options.anonymousId ?? DEFAULT_ANONYMOUS_ID;
    this.now = options.now ?? (() => new Date());
    this.onError = options.onError;
  }

  /**
   * Record a hit on a deprecated policy. Resolves to the updated record,
   * or `undefined` if the storage adapter failed.
   */
  async record(policyId: string, req: TrackableRequest): Promise<UsageRecord | undefined> {
    const consumerId = resolveConsumerId(req, this.identifier) ?? this.anonymousId;
    try {
      return await this.storage.increment({
        policyId,
        consumerId,
        timestamp: this.now(),
        method: req.method?.toUpperCase(),
        path: req.path,
      });
    } catch (error) {
      this.onError?.(error);
      return undefined;
    }
  }

  topConsumers(policyId: string, limit = 10, since?: Date): Promise<UsageRecord[]> {
    return this.storage.list({ policyId, limit, since });
  }

  allUsage(since?: Date): Promise<UsageRecord[]> {
    return this.storage.list({ since });
  }

  reset(policyId?: string): Promise<void> {
    return this.storage.reset(policyId);
  }
}

export function createUsageTracker(options?: UsageTrackerOptions): UsageTracker {
  return new UsageTracker(options);
}

export type { StorageAdapter, UsageRecord } from './storage/types';

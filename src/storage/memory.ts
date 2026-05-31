import {
  applyUsageQuery,
  cloneRecord,
  usageKey,
  type StorageAdapter,
  type UsageEvent,
  type UsageQuery,
  type UsageRecord,
} from './types';

export interface MemoryStorageOptions {
  /**
   * Maximum number of distinct (policy, consumer) pairs to retain.
   * When exceeded, the least recently seen entry is evicted.
   * Defaults to 10_000.
   */
  maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

/**
 * Process-local storage adapter. Suitable for tests, single-instance
 * deployments, and as a reference implementation of `StorageAdapter`.
 */
export class MemoryStorage implements StorageAdapter {
  readonly name = 'memory';

  private readonly records = new Map<string, UsageRecord>();
  private readonly maxEntries: number;

  constructor(options: MemoryStorageOptions = {}) {
    const max = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(max) || max <= 0) {
      throw new RangeError('maxEntries must be a positive integer');
    }
    this.maxEntries = max;
  }

  async increment(event: UsageEvent): Promise<UsageRecord> {
    const key = usageKey(event.policyId, event.consumerId);
    const existing = this.records.get(key);
    const seenAt = new Date(event.timestamp.getTime());

    let record: UsageRecord;
    if (existing) {
      // Re-insert so Map iteration order reflects recency for LRU eviction.
      this.records.delete(key);
      record = {
        ...existing,
        count: existing.count + 1,
        lastSeen: seenAt > existing.lastSeen ? seenAt : existing.lastSeen,
        lastMethod: event.method ?? existing.lastMethod,
        lastPath: event.path ?? existing.lastPath,
      };
    } else {
      record = {
        policyId: event.policyId,
        consumerId: event.consumerId,
        count: 1,
        firstSeen: seenAt,
        lastSeen: seenAt,
        lastMethod: event.method,
        lastPath: event.path,
      };
    }

    this.records.set(key, record);
    this.evictIfNeeded();
    return cloneRecord(record);
  }

  async get(policyId: string, consumerId: string): Promise<UsageRecord | undefined> {
    const record = this.records.get(usageKey(policyId, consumerId));
    return record ? cloneRecord(record) : undefined;
  }

  async list(query?: UsageQuery): Promise<UsageRecord[]> {
    return applyUsageQuery(this.records.values(), query);
  }

  async reset(policyId?: string): Promise<void> {
    if (policyId === undefined) {
      this.records.clear();
      return;
    }
    for (const [key, record] of this.records) {
      if (record.policyId === policyId) this.records.delete(key);
    }
  }

  async close(): Promise<void> {
    this.records.clear();
  }

  /** Number of tracked (policy, consumer) pairs. Mainly useful in tests. */
  get size(): number {
    return this.records.size;
  }

  private evictIfNeeded(): void {
    while (this.records.size > this.maxEntries) {
      const oldest = this.records.keys().next();
      if (oldest.done) return;
      this.records.delete(oldest.value);
    }
  }
}

export function createMemoryStorage(options?: MemoryStorageOptions): MemoryStorage {
  return new MemoryStorage(options);
}

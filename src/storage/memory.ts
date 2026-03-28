import type { UsageQuery, UsageRecord, UsageStore } from '../tracking';

export interface MemoryStoreOptions {
  /**
   * Maximum number of (route, consumer) pairs retained. When exceeded, the
   * least recently seen entry is evicted. Defaults to 10_000.
   */
  maxEntries?: number;
}

const SEP = '\u0000';

/**
 * In-process usage store. Suitable for development, tests and single-instance
 * deployments. Data is lost on restart.
 */
export class MemoryUsageStore implements UsageStore {
  private readonly records = new Map<string, UsageRecord>();
  private readonly maxEntries: number;

  constructor(options: MemoryStoreOptions = {}) {
    this.maxEntries = options.maxEntries ?? 10_000;
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new RangeError(`maxEntries must be a positive integer, received ${this.maxEntries}`);
    }
  }

  get size(): number {
    return this.records.size;
  }

  async increment(routeId: string, consumerId: string, at: number): Promise<void> {
    const key = routeId + SEP + consumerId;
    const existing = this.records.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastSeen = Math.max(existing.lastSeen, at);
      existing.firstSeen = Math.min(existing.firstSeen, at);
      // Re-insert so Map iteration order reflects recency.
      this.records.delete(key);
      this.records.set(key, existing);
      return;
    }

    if (this.records.size >= this.maxEntries) {
      const oldest = this.records.keys().next();
      if (!oldest.done) this.records.delete(oldest.value);
    }

    this.records.set(key, { routeId, consumerId, count: 1, firstSeen: at, lastSeen: at });
  }

  async list(query: UsageQuery = {}): Promise<UsageRecord[]> {
    const result: UsageRecord[] = [];
    for (const record of this.records.values()) {
      if (query.routeId !== undefined && record.routeId !== query.routeId) continue;
      if (query.since !== undefined && record.lastSeen < query.since) continue;
      result.push({ ...record });
    }
    return result;
  }

  async reset(routeId?: string): Promise<void> {
    if (routeId === undefined) {
      this.records.clear();
      return;
    }
    for (const [key, record] of this.records) {
      if (record.routeId === routeId) this.records.delete(key);
    }
  }
}

export function createMemoryStore(options?: MemoryStoreOptions): MemoryUsageStore {
  return new MemoryUsageStore(options);
}

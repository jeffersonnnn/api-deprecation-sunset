# Writing a storage adapter

Usage tracking persists data through a `StorageAdapter`. The library ships `MemoryStorage`; any other backend can be plugged in by implementing the interface exported from `src/storage/types.ts`.

## The interface

```ts
export interface UsageRecord {
  policyId: string;
  consumer: string;
  count: number;
  firstSeen: Date;
  lastSeen: Date;
}

export interface StorageAdapter {
  /** Increment the hit counter for a consumer on a policy. */
  increment(policyId: string, consumer: string, at: Date): Promise<void>;

  /** Return records for a policy, sorted by descending count. */
  list(policyId: string, options?: { limit?: number }): Promise<UsageRecord[]>;

  /** Remove all records for a policy (e.g. after it is fully sunset). */
  clear(policyId: string): Promise<void>;

  /** Optional: release connections or timers. */
  close?(): Promise<void>;
}
```

## Requirements

1. **`increment` must be safe under concurrency.** Multiple requests for the same consumer can arrive at once. Use an atomic operation in your backend (`HINCRBY` in Redis, `INSERT ... ON CONFLICT DO UPDATE` in SQLite/Postgres).
2. **`firstSeen` is set once.** Only the first increment for a `(policyId, consumer)` pair sets `firstSeen`; every increment updates `lastSeen`.
3. **`list` sorts by `count` descending.** Ties may be broken in any order, but the order should be stable between calls.
4. **Dates round-trip as `Date` objects.** Store them however you like (ISO strings, epoch millis) but convert back before returning.
5. **Do not throw for unknown policies.** `list` and `clear` on a policy with no records resolve to `[]` and `undefined` respectively.

## Example: a minimal Redis-style adapter

```ts
import type { StorageAdapter, UsageRecord } from 'api-deprecation-sunset';

export class KeyValueStorage implements StorageAdapter {
  constructor(private readonly kv: SomeKeyValueClient, private readonly prefix = 'ads') {}

  async increment(policyId: string, consumer: string, at: Date): Promise<void> {
    const key = `${this.prefix}:${policyId}:${consumer}`;
    const ts = at.getTime();
    await this.kv.multi()
      .hincrby(key, 'count', 1)
      .hsetnx(key, 'firstSeen', ts)
      .hset(key, 'lastSeen', ts)
      .sadd(`${this.prefix}:${policyId}`, consumer)
      .exec();
  }

  async list(policyId: string, options: { limit?: number } = {}): Promise<UsageRecord[]> {
    const consumers = await this.kv.smembers(`${this.prefix}:${policyId}`);
    const records = await Promise.all(
      consumers.map(async (consumer) => {
        const h = await this.kv.hgetall(`${this.prefix}:${policyId}:${consumer}`);
        return {
          policyId,
          consumer,
          count: Number(h.count),
          firstSeen: new Date(Number(h.firstSeen)),
          lastSeen: new Date(Number(h.lastSeen)),
        };
      }),
    );
    records.sort((a, b) => b.count - a.count);
    return options.limit ? records.slice(0, options.limit) : records;
  }

  async clear(policyId: string): Promise<void> {
    const consumers = await this.kv.smembers(`${this.prefix}:${policyId}`);
    await this.kv.del(
      `${this.prefix}:${policyId}`,
      ...consumers.map((c) => `${this.prefix}:${policyId}:${c}`),
    );
  }
}
```

## Testing your adapter

The behaviors above are exercised against `MemoryStorage` in the test suite. When adding a new adapter, run the same scenarios against it:

- concurrent increments produce the correct total,
- `firstSeen` stays fixed while `lastSeen` advances,
- `list` respects `limit` and ordering,
- `clear` removes only the targeted policy.

A shared conformance suite will be published alongside the official Redis and SQLite adapters.

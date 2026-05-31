/**
 * Shared contract for usage storage backends.
 *
 * Every adapter (memory, Redis, SQLite, ...) implements `StorageAdapter`
 * so the tracker and the CLI reporter never depend on a concrete backend.
 */

export interface UsageEvent {
  /** Identifier of the deprecation policy that matched the request. */
  policyId: string;
  /** Resolved consumer identifier (API key, user agent, custom id). */
  consumerId: string;
  /** Time the request was observed. */
  timestamp: Date;
  method?: string;
  path?: string;
}

export interface UsageRecord {
  policyId: string;
  consumerId: string;
  count: number;
  firstSeen: Date;
  lastSeen: Date;
  lastMethod?: string;
  lastPath?: string;
}

export interface UsageQuery {
  /** Restrict results to a single policy. */
  policyId?: string;
  /** Only include consumers seen at or after this date. */
  since?: Date;
  /** Maximum number of records to return, ordered by count descending. */
  limit?: number;
}

export interface StorageAdapter {
  /** Human readable adapter name, used in reports and diagnostics. */
  readonly name: string;
  /** Record a single usage event and return the updated aggregate. */
  increment(event: UsageEvent): Promise<UsageRecord>;
  /** Fetch the aggregate for one consumer of one policy. */
  get(policyId: string, consumerId: string): Promise<UsageRecord | undefined>;
  /** List aggregates matching the query, sorted by count descending. */
  list(query?: UsageQuery): Promise<UsageRecord[]>;
  /** Clear stored usage, optionally scoped to one policy. */
  reset(policyId?: string): Promise<void>;
  /** Release any underlying connections. */
  close?(): Promise<void>;
}

/** Builds the canonical composite key used by key/value backends. */
export function usageKey(policyId: string, consumerId: string): string {
  return `${encodeURIComponent(policyId)}::${encodeURIComponent(consumerId)}`;
}

/** Applies a `UsageQuery` to an in-memory list of records. */
export function applyUsageQuery(
  records: Iterable<UsageRecord>,
  query: UsageQuery = {}
): UsageRecord[] {
  const { policyId, since, limit } = query;
  const sinceMs = since?.getTime();
  const result: UsageRecord[] = [];

  for (const record of records) {
    if (policyId !== undefined && record.policyId !== policyId) continue;
    if (sinceMs !== undefined && record.lastSeen.getTime() < sinceMs) continue;
    result.push(cloneRecord(record));
  }

  result.sort(
    (a, b) => b.count - a.count || b.lastSeen.getTime() - a.lastSeen.getTime()
  );

  return limit !== undefined && limit >= 0 ? result.slice(0, limit) : result;
}

export function cloneRecord(record: UsageRecord): UsageRecord {
  return {
    ...record,
    firstSeen: new Date(record.firstSeen.getTime()),
    lastSeen: new Date(record.lastSeen.getTime()),
  };
}

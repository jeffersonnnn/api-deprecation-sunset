# api-deprecation-sunset

Manage the full lifecycle of deprecated API endpoints from TypeScript. Declare a policy once, and every matching response carries standards-compliant `Deprecation`, `Sunset`, and `Link` headers. Usage from each consumer is tracked so you know who still needs to migrate before the sunset date.

> **Status:** pre-1.0. The policy, header, and tracking APIs described below are stable in shape but may still receive breaking changes. Brownouts, framework adapters, and the CLI report are in progress.

## Why

Removing an endpoint is easy. Removing it without breaking someone is not. This library helps you:

- Tell clients, in a machine-readable way, that an endpoint is going away ([RFC 9745](https://www.rfc-editor.org/rfc/rfc9745) `Deprecation` and [RFC 8594](https://www.rfc-editor.org/rfc/rfc8594) `Sunset`).
- Point them at the replacement and migration notes via `Link` headers.
- See which API keys or user agents are still calling deprecated routes.

## Installation

```sh
npm install api-deprecation-sunset
```

Requires Node.js 18 or newer.

## Quick start

```ts
import {
  definePolicy,
  buildDeprecationHeaders,
  createUsageTracker,
  MemoryStorage,
} from 'api-deprecation-sunset';

const legacyUsers = definePolicy({
  id: 'legacy-users-v1',
  match: { method: 'GET', path: '/v1/users/:id' },
  deprecatedAt: '2024-09-01T00:00:00Z',
  sunsetAt: '2025-03-01T00:00:00Z',
  replacement: 'https://api.example.com/v2/users/{id}',
  documentation: 'https://docs.example.com/migrations/users-v2',
  migrationNotes: 'The v2 endpoint returns `profile` as a nested object.',
});

const tracker = createUsageTracker({
  storage: new MemoryStorage(),
  identify: (req) => req.headers['x-api-key'] ?? req.headers['user-agent'] ?? 'anonymous',
});

// Inside any request handler:
const headers = buildDeprecationHeaders(legacyUsers, new Date());
for (const [name, value] of Object.entries(headers)) {
  res.setHeader(name, value);
}
await tracker.record(legacyUsers.id, req);
```

A response for the request above will include:

```http
Deprecation: @1725148800
Sunset: Sat, 01 Mar 2025 00:00:00 GMT
Link: <https://api.example.com/v2/users/{id}>; rel="successor-version", <https://docs.example.com/migrations/users-v2>; rel="deprecation"; type="text/html"
```

## Policies

A policy describes one deprecated route or version. `definePolicy` validates the input and returns a frozen, normalized object.

| Field            | Type                         | Required | Description |
| ---------------- | ---------------------------- | -------- | ----------- |
| `id`             | `string`                     | yes      | Stable identifier used as the key for usage tracking. |
| `match`          | `{ method?, path }` or `{ version }` | yes | Which requests the policy applies to. `path` supports `:param` segments. |
| `deprecatedAt`   | `string \| Date`             | yes      | When the endpoint became deprecated. Emitted in the `Deprecation` header. |
| `sunsetAt`       | `string \| Date`             | no       | When the endpoint stops working. Emitted in the `Sunset` header. Must be after `deprecatedAt`. |
| `replacement`    | `string`                     | no       | URL of the successor endpoint (`rel="successor-version"`). |
| `documentation`  | `string`                     | no       | URL of human-readable migration docs (`rel="deprecation"`). |
| `migrationNotes` | `string`                     | no       | Free-form notes, surfaced in reports and event hooks. |

`definePolicy` throws a `PolicyValidationError` when dates are unparsable, when `sunsetAt` precedes `deprecatedAt`, or when URLs are not absolute.

### Matching requests

Use `matchPolicy(policies, { method, path })` to find the policy that applies to an incoming request. When several policies match, the most specific path wins (literal segments beat `:param` segments), then the one declared first.

## Headers

`buildDeprecationHeaders(policy, now?)` returns a plain record of header names to values, so it works with any HTTP framework.

- `Deprecation` is always emitted once `now >= deprecatedAt`, using the structured-field date form `@<unix-seconds>`.
- `Sunset` is emitted whenever `sunsetAt` is set, formatted as an HTTP-date.
- `Link` combines `replacement` and `documentation` into a single header value. If your response already has a `Link` header, merge with `mergeLinkHeader(existing, generated)` instead of overwriting.

Before `deprecatedAt`, no headers are returned. This lets you ship policies ahead of time.

## Time helpers

`src/time.ts` exposes small utilities used throughout the library and handy in your own code:

- `daysUntil(date, now?)` - whole days remaining, negative once the date has passed.
- `toHttpDate(date)` - RFC 7231 IMF-fixdate string.
- `toUnixSeconds(date)` - integer seconds since the epoch.

All helpers accept an optional `now` so they are deterministic in tests.

## Usage tracking

`createUsageTracker` records each hit against a deprecated policy, keyed by a consumer identifier you choose.

```ts
const tracker = createUsageTracker({
  storage: new MemoryStorage(),
  identify: (req) => req.headers['x-api-key'] ?? 'anonymous',
});

await tracker.record('legacy-users-v1', req);

const top = await tracker.topConsumers('legacy-users-v1', { limit: 10 });
// [{ consumer: 'key_abc', count: 412, firstSeen: Date, lastSeen: Date }, ...]
```

Tracking never throws into the request path: storage errors are passed to the optional `onError` callback and otherwise swallowed.

### Storage adapters

The in-memory adapter ships today and is suitable for development and single-process deployments. Redis and SQLite adapters are planned. To write your own, implement the `StorageAdapter` interface - see [docs/storage-adapters.md](docs/storage-adapters.md).

## Roadmap

- [x] Declarative policies
- [x] `Deprecation`, `Sunset`, and `Link` headers
- [x] Usage tracking with in-memory storage
- [ ] Redis and SQLite storage adapters
- [ ] Scheduled brownouts (410/503 by percentage or time window)
- [ ] Express, Fastify, Hono, and Koa adapters
- [ ] CLI report generator
- [ ] Webhook and event hooks for milestones

## Development

```sh
npm install
npm test        # vitest
npm run lint    # eslint
npm run build   # tsup
```

## License

MIT

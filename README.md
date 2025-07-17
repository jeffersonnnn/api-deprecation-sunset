# api-deprecation-sunset

Declarative API deprecation lifecycles for TypeScript. Declare a policy next to your routes and the library handles the rest. It emits RFC 8594 `Sunset` and `Deprecation` headers, tracks which consumers still call old endpoints, and runs staged brownouts before final removal.

## Installation

```bash
npm install api-deprecation-sunset
```

To work on the library itself:

```bash
git clone https://github.com/your-org/api-deprecation-sunset.git
cd api-deprecation-sunset
npm install
npm run build
```

## Usage (Express)

```ts
import express from 'express';
import {
  DeprecationManager,
  definePolicies,
  expressMiddleware,
} from 'api-deprecation-sunset';

const policies = definePolicies([
  {
    route: '/v1/users/:id',
    methods: ['GET'],
    deprecatedAt: '2024-01-01',
    sunsetAt: '2024-12-31',
    replacement: 'https://api.example.com/v2/users/{id}',
    docs: 'https://docs.example.com/migrate-v2',
    brownout: { status: 503, rampDays: 30, maxPercentage: 25 },
  },
]);

const manager = new DeprecationManager({
  policies,
  identify: (req) => req.headers['x-api-key'] as string | undefined,
  milestones: [30, 7, 1],
});

manager.on((event) => {
  if (event.type === 'milestone') {
    console.warn(`${event.policy.route}: ${event.daysRemaining} days left, hit by ${event.consumer}`);
  }
});

const app = express();
app.use(expressMiddleware(manager));
app.get('/v1/users/:id', (req, res) => res.json({ id: req.params.id }));
app.listen(3000);
```

Responses on deprecated routes include headers like these:

```
Deprecation: @1704067200
Sunset: Tue, 31 Dec 2024 00:00:00 GMT
Link: <https://api.example.com/v2/users/{id}>; rel="successor-version", <https://docs.example.com/migrate-v2>; rel="deprecation"
```

## Brownouts

- **Ramp:** within `rampDays` of the sunset date, a growing share of requests fails, rising linearly up to `maxPercentage`.
- **Windows:** inside any listed `windows` (`{ start, end }`), every request fails.
- **After sunset:** requests return `410 Gone` unless `enforceSunset: false` is set.

## Reports

```ts
const report = await manager.generateReport({ topConsumers: 5 });
console.table(report);
```

## Roadmap

- Adapters for Fastify, Hono and Koa
- Redis and SQLite storage adapters
- `api-sunset report` CLI
- Built-in webhook dispatcher

## Scripts

```bash
npm run build   # compile to dist/
npm run lint    # eslint
npm test        # vitest
```

## License

MIT

# Route Pilot V1 — Valhalla primary + Google fallback

## What changed

The public driver flow and `/api/plan` endpoint stay the same.

Routing now works like this:

1. Google Geocoding resolves the shop Eircode and delivery Eircodes to latitude/longitude.
2. Successful geocodes are cached in `AUTH_KV` for 30 days.
3. Valhalla `/sources_to_targets` supplies the driving time/distance matrix.
4. Route Pilot keeps the existing nearest-next algorithm, now using the Valhalla matrix.
5. If Valhalla times out, returns an error, or has a bad/missing matrix, Route Pilot automatically falls back to the old Google Compute Route Matrix flow.

This intentionally keeps the V1 route-selection behaviour unchanged. Only the normal routing data source changes.

## Development Valhalla server

By default the Worker uses:

`https://valhalla1.openstreetmap.de`

This is a public demo server and is for development/testing/fair use, not the final commercial production backend.

When you self-host Valhalla later, set the Worker variable:

`VALHALLA_BASE_URL=https://your-valhalla-host.example.com`

No code change is required.

## Google usage tracking

Each plan records:

- Google Geocoding requests
- 30-day Geocoding cache hits
- Valhalla requests
- Google fallback Matrix requests
- Google fallback Matrix elements
- whether the plan used Valhalla or Google fallback

Admin API:

`/admin/api/routing-usage?days=30`

The generated `/admin/` cards also show a compact 30-day summary.

## D1 migration

A new migration is included:

`migrations/0002_routing_usage.sql`

Apply migrations before/with deployment:

```bash
npx wrangler d1 migrations apply routepilot-db --remote
```

Then regenerate static builds and deploy:

```bash
python3 generate.py
npx wrangler deploy
```

## Expected behaviour

For a normal successful Valhalla plan:

- `routeStats.engine = "valhalla"`
- `routeStats.fallback = false`
- `routeStats.apiElements = 0`
- `routeStats.googleMatrixElements = 0`

If Valhalla is unavailable:

- `routeStats.engine = "google"`
- `routeStats.fallback = true`
- `routeStats.fallbackReason` explains why
- `routeStats.googleMatrixElements` contains the actual Google Matrix elements used

## Important

The existing Google key is still required because it provides:

- Geocoding
- shop proximity checks already present in V1
- emergency Google Routes fallback

The key therefore needs the APIs already used by the app plus Geocoding enabled.

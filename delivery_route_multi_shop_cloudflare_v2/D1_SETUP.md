# Route Pilot D1 setup

This version keeps authentication/config/cache data in `AUTH_KV`, but stores the live driver slot state and last-known driver location in Cloudflare D1.

## 1. Create the D1 database

From the Worker project folder:

```bash
npx wrangler d1 create routepilot-db
```

Cloudflare will return a database ID.

## 2. Bind it to the Worker

Use binding name exactly:

```text
ROUTEPILOT_DB
```

Either add the D1 binding in Cloudflare Dashboard → Worker → Settings → Bindings, or uncomment the `d1_databases` block in `wrangler.jsonc` and paste the database ID.

## 3. Apply the schema

```bash
npx wrangler d1 migrations apply routepilot-db --remote
```

This creates the `driver_slots` table from `migrations/0001_driver_slots.sql`.

## 4. Deploy

Deploy as normal after the D1 binding and migration exist.

## What changed

- Driver sessions, manager sessions, manager codes, login throttling and Eircode cache remain in KV.
- Driver live slot state, delivery counts, route/order state and last-known GPS coordinates are stored in D1.
- Manager status no longer returns any GPS coordinates.
- The Manager page only requests one driver's location when **VIEW LOCATION** is clicked.
- Manager dashboard status refresh is every 30 seconds and pauses while the page is hidden.
- Driver GPS is sampled continuously on-device but uploaded only when useful: at most once per minute while moving ~100m+, or every 5 minutes as a stationary heartbeat.

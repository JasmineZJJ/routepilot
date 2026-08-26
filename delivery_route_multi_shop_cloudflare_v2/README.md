# Route Pilot — Multi-Shop Worker

One Cloudflare Worker generates isolated delivery sites, a private platform Admin, and one Shop Manager portal per store.

## Access model

- `/admin/` — platform Admin, protected by Cloudflare Access.
- `/app/` — driver-only mobile app entry; it does not expose Manager or Admin links.
- `/manage/<site_name>/` — shop owner portal using a shop-specific manager code.
- `/<site_name>/` — driver page using one-time four-digit codes.
- Each protected shop has its own configurable driver-slot limit.
- Driver codes work once and expire after 30 minutes if unused.
- Driver sessions last 12 hours unless revoked earlier.
- Sessions are bound to one immutable `shop_id` and cannot cross shops.
- Inactive subscriptions cannot plan routes, even with old pages or cookies.

## Shop registry

```csv
shop_id,shop_name,eircode,site_name,status,access_mode,max_driver_slots
S0001,Kildare Store,R51 K573,kildare,active,protected,5
```

Use `protected` for production subscriptions. `open` is a legacy/public mode where anyone with the URL can use an active shop.
Set `max_driver_slots` separately for each shop from `1` to `20`; if omitted, it defaults to `3`.

## Build

```text
python3 generate.py
```

This creates driver pages, manager pages, the platform Admin and `worker-shop-config.js`. Edit shared driver UI in `template/` and shared manager UI in `manager-template/`.

## Required Cloudflare resources

- KV binding `AUTH_KV` (declared in `wrangler.jsonc`; current Workers Builds can provision it automatically).
- Secret `AUTH_SIGNING_SECRET` containing a long random value.
- One Google secret per active shop, for example `GOOGLE_API_KEY_S0001`.

Never commit real secrets to GitHub.

## First use

1. Confirm Cloudflare Access protects `/admin/*`.
2. Ask the shop owner to choose a 6–20 character letter/number manager code.
3. Open `/admin/`, choose **SET / CHANGE MANAGER CODE**, and enter their chosen code.
4. The Admin dashboard can reveal the saved Manager Code after it has been saved with this version.
5. Give the owner their `/manage/<site_name>/` address.
6. The owner signs in and generates codes for available driver slots.

Resetting a manager code invalidates older manager sessions on their next request.

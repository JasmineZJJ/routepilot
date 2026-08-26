# Cloudflare deployment checklist

## Build

Keep the Worker root at `delivery_route_multi_shop_cloudflare_v2` and use:

```text
python3 generate.py
```

The Worker entry point and static asset directory are already set in `wrangler.jsonc`.

## KV storage

`wrangler.jsonc` declares `AUTH_KV` without an account-specific ID. Current Wrangler and Workers Builds can automatically provision it. After deployment verify:

```text
Worker → Settings → Bindings → KV namespace bindings
Variable name: AUTH_KV
```

## Secrets

Add encrypted Worker secrets:

```text
AUTH_SIGNING_SECRET = a random value at least 32 characters long
GOOGLE_API_KEY_S0001 = Google Routes key for S0001
GOOGLE_API_KEY_S0002 = Google Routes key for S0002
```

Repeat the Google secret for every active Shop ID.

## Cloudflare Access

Protect only the platform administrator path:

```text
routepilot.jzjapps.workers.dev/admin/*
```

The wildcard is required because manager-code creation uses `/admin/api/manager-code`. Do not include driver shop paths or `/manage/*` in this Admin policy.

## Initialise a shop

1. Open `/admin/`.
2. Ask the owner to choose a 6–20 character letter/number code.
3. Click **SET / CHANGE MANAGER CODE** and enter the owner's chosen code.
4. Give the owner `/manage/<site_name>/`.
5. The owner generates up to three temporary driver codes.

## Suspend a subscription

Set `status` in `shops.csv` to `inactive` and deploy. The backend then rejects driver login and route planning for that Shop ID, regardless of cached pages or cookies.

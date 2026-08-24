# Delivery Route — Multi-Shop Cloudflare Generator

GitHub stores the shop list, but not the real Google API keys.

## shops.csv

```csv
shop_id,shop_name,eircode,site_name
S0001,Kildare Store,R51 K573,kildare
S0002,Naas Store,W91 XXXX,naas
```

## API keys

Store the real keys in Cloudflare Environment Variables.

Recommended variable:

`SHOP_API_KEYS_JSON`

Example:

```json
{"S0001":"GOOGLE_KEY_1","S0002":"GOOGLE_KEY_2"}
```

You can also use separate variables:

`GOOGLE_API_KEY_S0001`

`GOOGLE_API_KEY_S0002`

## Cloudflare build settings

Build command:

```text
python3 generate.py
```

Build output directory:

```text
builds
```

Root directory: leave blank.

## Add a shop

1. Add one row to `shops.csv`.
2. Add its API key to Cloudflare.
3. Commit to GitHub.
4. Cloudflare rebuilds all shop pages automatically.

Only edit the master website inside `template/`.

Cloudflare deployment test

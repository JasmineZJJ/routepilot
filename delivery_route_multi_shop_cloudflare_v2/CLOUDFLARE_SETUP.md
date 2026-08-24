# Cloudflare Setup

1. Connect the Private GitHub repository.
2. Framework preset: None
3. Build command: `python3 generate.py`
4. Build output directory: `builds`
5. Add environment variable `SHOP_API_KEYS_JSON`.

Example:

```json
{"S0001":"AIza...","S0002":"AIza..."}
```

Generated shop pages will be available under paths such as:

`/S0001/`
`/S0002/`

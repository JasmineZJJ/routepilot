# Delivery Route Multi-Shop Generator

1. Add one row per shop to `shops.csv`.
2. Run `python3 generate.py`.
3. Each shop appears in `builds/<shop_id>/`.
4. Deploy each generated folder to that shop's Netlify site.

Only edit the website inside `template/`.

The template uses:
- `{{SHOP_NAME}}`
- `{{SHOP_EIRCODE}}`
- `{{GOOGLE_API_KEY}}`
- `{{SITE_NAME}}`

English is the default language. Drivers can switch to Chinese from the top-right button.

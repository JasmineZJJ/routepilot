# Route Pilot – Valhalla primary routing

This build uses:

1. Google Geocoding API to convert the shop/order Eircodes to latitude/longitude.
2. `AUTH_KV` as a 30-day TTL cache for those geocoded coordinates.
3. Valhalla `/sources_to_targets` as the primary route-time matrix.
4. Google Routes `computeRouteMatrix` only as an automatic fallback when Valhalla times out, returns an error, or returns an unusable matrix.

## Cloudflare variable

Optional (recommended for testing):

- `VALHALLA_BASE_URL=https://valhalla1.openstreetmap.de`

If it is omitted, the Worker currently uses that same URL as its default.
For production, point `VALHALLA_BASE_URL` at your own self-hosted Valhalla service.

## Notes

- The public Valhalla host is for testing/fair-use, not production reliability.
- Valhalla is tried twice for transient 429/502/503/504/timeouts before Google Routes fallback.
- Driver Priority behavior and the existing nearest-next ordering behavior are preserved.
- On a successful Valhalla plan, Google route Matrix elements are 0. Google Geocoding requests are tracked separately internally.

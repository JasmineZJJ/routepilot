# Login location reliability update

- Login/shop-entry now uses `watchPosition()` for up to 12 seconds instead of trusting the first GPS fix.
- It selects the most accurate fix received and completes early once accuracy reaches 100 m or better.
- A fix up to 750 m accuracy can be used after the settling window; worse fixes are rejected as uncertain rather than treated as definitely outside the shop area.
- Server geofence checks include the reported location accuracy when deciding whether the device can be proven to be outside the 1 km boundary.
- Existing valid 12-hour driver sessions still resume without a new proximity check.
- Service-worker cache versions were bumped so deployed clients pick up the new login code.

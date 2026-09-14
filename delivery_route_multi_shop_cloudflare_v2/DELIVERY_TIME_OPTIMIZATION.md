# Route Pilot delivery-time optimization

This version changes only the primary Valhalla route ordering logic.

Goal priority:
1. Customers receive food as early as possible.
2. Avoid leaving the last customer waiting too long.
3. Keep the driver's overall round trip efficient.

For 1-8 deliveries, Route Pilot evaluates every stop order using the Valhalla matrix and scores:

`sum(customer arrival times) + 0.35 * last customer arrival time + 0.05 * round-trip time`

This usually keeps nearby drops early, but can change the order when a strictly greedy nearest-next choice would make the overall customer delivery times worse.

For more than 8 deliveries, it falls back to nearest-next to avoid factorial growth.

Google Routes fallback is unchanged and still uses the existing nearest-next logic if Valhalla is unavailable.

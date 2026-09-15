# Route Pilot bug-fix patch

This build keeps the existing routing behavior and adds two stability/accounting fixes:

1. Google Route Matrix usage is now recorded even when a planning attempt fails after Google Matrix calls have already been made. Admin totals therefore include billed elements from failed attempts too.
2. Front-end planning now uses an `ordersVersion` guard. If orders are added, deleted, edited, cleared, or Priority changes while a planning request is in flight, the stale response is discarded instead of overwriting the newer order state.

No D1 schema change is required. Existing `routing_usage` table is reused.

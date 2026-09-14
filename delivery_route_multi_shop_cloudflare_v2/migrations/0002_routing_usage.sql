CREATE TABLE IF NOT EXISTS routing_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  shop_id TEXT NOT NULL,
  order_count INTEGER NOT NULL DEFAULT 0,
  engine TEXT NOT NULL DEFAULT 'unknown',
  fallback INTEGER NOT NULL DEFAULT 0,
  geocoding_requests INTEGER NOT NULL DEFAULT 0,
  geocoding_cache_hits INTEGER NOT NULL DEFAULT 0,
  valhalla_requests INTEGER NOT NULL DEFAULT 0,
  google_matrix_requests INTEGER NOT NULL DEFAULT 0,
  google_matrix_elements INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_routing_usage_shop_created
  ON routing_usage (shop_id, created_at);

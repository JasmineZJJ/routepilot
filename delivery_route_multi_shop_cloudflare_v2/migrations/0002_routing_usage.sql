CREATE TABLE IF NOT EXISTS routing_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  usage_day TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  order_count INTEGER NOT NULL DEFAULT 0,
  engine TEXT NOT NULL,
  fallback INTEGER NOT NULL DEFAULT 0,
  fallback_reason TEXT,
  geocoding_requests INTEGER NOT NULL DEFAULT 0,
  geocoding_cache_hits INTEGER NOT NULL DEFAULT 0,
  valhalla_requests INTEGER NOT NULL DEFAULT 0,
  google_matrix_requests INTEGER NOT NULL DEFAULT 0,
  google_matrix_elements INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_routing_usage_day ON routing_usage(usage_day);
CREATE INDEX IF NOT EXISTS idx_routing_usage_shop_day ON routing_usage(shop_id, usage_day);

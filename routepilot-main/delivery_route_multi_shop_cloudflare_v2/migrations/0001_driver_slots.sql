CREATE TABLE IF NOT EXISTS driver_slots (
  shop_id TEXT NOT NULL,
  slot INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  session_hash TEXT,
  driver_name TEXT,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  remaining_count INTEGER NOT NULL DEFAULT 0,
  remaining_orders_json TEXT NOT NULL DEFAULT '[]',
  order_assignments_json TEXT NOT NULL DEFAULT '[]',
  latitude REAL,
  longitude REAL,
  accuracy REAL,
  location_updated_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, slot)
);

CREATE INDEX IF NOT EXISTS idx_driver_slots_shop_status
  ON driver_slots (shop_id, status);

CREATE INDEX IF NOT EXISTS idx_driver_slots_expiry
  ON driver_slots (expires_at);

PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 1500;

CREATE TABLE IF NOT EXISTS stock (
  sku TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  on_hand INTEGER NOT NULL CHECK (on_hand >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  sku TEXT NOT NULL REFERENCES stock(sku),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  released_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS open_holds ON holds(sku, expires_at)
WHERE released_at IS NULL;

INSERT OR IGNORE INTO stock (sku, name, on_hand) VALUES
  ('AP-1002', 'OEM Oil Filter', 3),
  ('AP-1015', 'Timing Belt', 1),
  ('AP-1035', 'Timing Belt', 4);

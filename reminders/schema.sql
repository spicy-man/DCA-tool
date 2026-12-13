CREATE TABLE IF NOT EXISTS plans (
  token TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  target TEXT NOT NULL,
  symbols TEXT NOT NULL,
  buyDay INTEGER NOT NULL,
  lang TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  due TEXT NOT NULL,
  lastSent TEXT,
  retryAt INTEGER NOT NULL DEFAULT 0,
  UNIQUE(channel, target)
);
CREATE INDEX IF NOT EXISTS delivery ON plans(channel, paused, due, retryAt);

CREATE TABLE IF NOT EXISTS pending (
  token TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  target TEXT,
  symbols TEXT NOT NULL,
  buyDay INTEGER NOT NULL,
  lang TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expiry ON pending(expires);
CREATE TABLE IF NOT EXISTS limits_daily (
  bucket TEXT PRIMARY KEY,
  used INTEGER NOT NULL,
  expires INTEGER NOT NULL
);

-- Independent of signal delivery. A replacement plan rotates the key.
CREATE TABLE IF NOT EXISTS confirmations (
  token TEXT PRIMARY KEY REFERENCES plans(token) ON DELETE CASCADE ON UPDATE CASCADE,
  retryAt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0
);

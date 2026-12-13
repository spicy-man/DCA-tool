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

-- 30-day, pseudonymous operational history. No addresses, bearer keys or mail content.
CREATE TABLE IF NOT EXISTS reminder_events (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  detail TEXT NOT NULL,
  attempt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reminder_events_at ON reminder_events(at);
CREATE INDEX IF NOT EXISTS reminder_events_recipient ON reminder_events(recipient, at);
CREATE TABLE IF NOT EXISTS reminder_health (
  name TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

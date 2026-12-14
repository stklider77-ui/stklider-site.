CREATE TABLE IF NOT EXISTS reviews (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 company TEXT,
 project TEXT,
 rating TEXT NOT NULL,
 review TEXT NOT NULL,
 contact TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','published','rejected')),
 publication_consent INTEGER NOT NULL DEFAULT 0,
 ip_hash TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 moderated_at TEXT,
 moderated_by TEXT,
 published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reviews_status_created ON reviews(status, created_at);
CREATE INDEX IF NOT EXISTS idx_reviews_ip_created ON reviews(ip_hash, created_at);

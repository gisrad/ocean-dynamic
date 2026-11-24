CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feed TEXT NOT NULL,
  run_id TEXT NOT NULL,
  ok INTEGER NOT NULL,
  summary_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ingest_runs_feed_created ON ingest_runs (feed, created_at);

CREATE TABLE IF NOT EXISTS coastal_summaries (
  region TEXT NOT NULL,
  corridor_id TEXT NOT NULL,
  peak_hs REAL,
  rob_risk TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (region, corridor_id)
);
CREATE INDEX IF NOT EXISTS coastal_summaries_updated ON coastal_summaries (updated_at);

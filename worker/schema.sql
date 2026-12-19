-- MediaLoop OS operational D1 schema (10 tables, 100% brand-agnostic)

CREATE TABLE IF NOT EXISTS brands (
  slug TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  default_voice TEXT NOT NULL DEFAULT 'Algenib',
  status TEXT NOT NULL DEFAULT 'active',
  config_json TEXT NOT NULL DEFAULT '{}',
  design_md TEXT NOT NULL DEFAULT '',
  synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id TEXT PRIMARY KEY,
  brand_slug TEXT NOT NULL,
  topic TEXT NOT NULL,
  voice TEXT NOT NULL DEFAULT 'Algenib',
  status TEXT NOT NULL DEFAULT 'queued',
  telegram_message_id INTEGER,
  script_json TEXT,
  video_meta_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_chat_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS interruptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  brand_slug TEXT NOT NULL,
  rule_number INTEGER NOT NULL,
  reason TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS analytics_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_slug TEXT NOT NULL,
  platform TEXT NOT NULL,
  metric_date TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(brand_slug, platform, metric_date)
);

CREATE TABLE IF NOT EXISTS analytics_videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_slug TEXT NOT NULL,
  platform TEXT NOT NULL,
  video_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  saves INTEGER NOT NULL DEFAULT 0,
  voice TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(brand_slug, platform, video_id)
);

CREATE TABLE IF NOT EXISTS competitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_slug TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'youtube',
  handle TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  channel_title TEXT NOT NULL DEFAULT '',
  subscribers INTEGER NOT NULL DEFAULT 0,
  median_views INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(brand_slug, platform, handle)
);

CREATE TABLE IF NOT EXISTS competitor_outliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_slug TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'youtube',
  handle TEXT NOT NULL,
  video_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  median_views INTEGER NOT NULL DEFAULT 0,
  outlier_score REAL NOT NULL DEFAULT 1.0,
  analysis_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(brand_slug, platform, video_id)
);

CREATE TABLE IF NOT EXISTS morning_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  digest_date TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('youtube_privacy', 'unlisted');
INSERT OR IGNORE INTO settings (key, value) VALUES ('active_brand', 'default');
INSERT OR IGNORE INTO settings (key, value) VALUES ('ui_lang', 'en');

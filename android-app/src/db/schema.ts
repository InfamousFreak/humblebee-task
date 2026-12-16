// Versioned, forward-only migrations. user_version pragma tracks applied level.
export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE apiaries (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, lat REAL, lng REAL,
      version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE hives (
      id TEXT PRIMARY KEY, apiary_id TEXT NOT NULL REFERENCES apiaries(id), label TEXT NOT NULL,
      queen_status TEXT NOT NULL DEFAULT 'UNKNOWN', frame_count INTEGER NOT NULL DEFAULT 0,
      brood_score INTEGER NOT NULL DEFAULT 0, pest_flags TEXT NOT NULL DEFAULT '[]',
      honey_kg REAL NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX idx_hives_apiary ON hives(apiary_id)`,
    `CREATE TABLE inspections (
      id TEXT PRIMARY KEY, hive_id TEXT NOT NULL, apiary_id TEXT NOT NULL, notes TEXT,
      queen_status TEXT, frame_count INTEGER, brood_score INTEGER, pest_flags TEXT NOT NULL DEFAULT '[]',
      honey_kg_harvested REAL NOT NULL DEFAULT 0,
      lat REAL, lng REAL, gps_accuracy REAL, captured_at TEXT NOT NULL,
      drone_ref TEXT, summary_local TEXT, brief_server TEXT,
      sync_state TEXT NOT NULL DEFAULT 'PENDING', base_version INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE hive_movements (
      id TEXT PRIMARY KEY, source_apiary_id TEXT NOT NULL, target_apiary_id TEXT NOT NULL,
      hive_ids TEXT NOT NULL, expected_count INTEGER NOT NULL, arrived_count INTEGER NOT NULL,
      dep_lat REAL, dep_lng REAL, dep_at TEXT, arr_lat REAL, arr_lng REAL, arr_at TEXT,
      transit_notes TEXT, vehicle TEXT, drone_ref TEXT,
      sync_state TEXT NOT NULL DEFAULT 'PENDING')`,
    // One row per photo: lets retry skip photos already SYNCED.
    `CREATE TABLE media (
      id TEXT PRIMARY KEY, parent_type TEXT NOT NULL, parent_id TEXT NOT NULL,
      local_path TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
      sync_state TEXT NOT NULL DEFAULT 'PENDING', remote_url TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
    `CREATE INDEX idx_media_parent ON media(parent_type, parent_id)`,
    `CREATE TABLE sync_outbox (
      client_tx_id TEXT PRIMARY KEY, op TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
      base_version INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, client_timestamp TEXT NOT NULL,
      lat REAL, lng REAL,
      sync_state TEXT NOT NULL DEFAULT 'PENDING', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, server_result TEXT, seq INTEGER)`,
    `CREATE INDEX idx_outbox_state ON sync_outbox(sync_state, seq)`,
  ],
  [`ALTER TABLE inspections ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0`],
];

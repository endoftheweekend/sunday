import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type KernelDB = DatabaseSync;

const MIGRATIONS: Array<{ id: number; sql: string }> = [
  {
    id: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        totp_secret TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS revoked_jtis (
        jti TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_revoked_jtis_expires ON revoked_jtis(expires_at);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT 'openrouter/auto',
        parent_session_id TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        summary_text TEXT NOT NULL DEFAULT '',
        summary_through_seq INTEGER NOT NULL DEFAULT 0,
        active_turn_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_name TEXT,
        tool_call_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq);

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        message_id UNINDEXED,
        session_id UNINDEXED,
        role UNINDEXED,
        content
      );

      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(message_id, session_id, role, content)
        VALUES (new.id, new.session_id, new.role, new.content);
      END;

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_path TEXT NOT NULL,
        extracted_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS session_artifacts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        path TEXT NOT NULL,
        sha256 TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        model TEXT NOT NULL,
        step_count INTEGER NOT NULL DEFAULT 0,
        step_limit INTEGER NOT NULL DEFAULT 10,
        error_text TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id, started_at);

      CREATE TABLE IF NOT EXISTS turn_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_turn_events_session_seq ON turn_events(session_id, seq);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        target TEXT NOT NULL,
        summary TEXT NOT NULL,
        diff_text TEXT NOT NULL,
        diff_sha256 TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        decided_at TEXT
      );

      CREATE TABLE IF NOT EXISTS app_tokens (
        app_name TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        revoked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS llm_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_name TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_llm_usage_app_created ON llm_usage(app_name, created_at);
    `,
  },
  {
    id: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS metrics_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        load_1m REAL NOT NULL,
        load_5m REAL NOT NULL,
        load_15m REAL NOT NULL,
        mem_used_mb REAL NOT NULL,
        mem_total_mb REAL NOT NULL,
        disk_used_gb REAL NOT NULL,
        disk_total_gb REAL NOT NULL,
        openrouter_usage_usd REAL,
        openrouter_limit_remaining_usd REAL
      );
      CREATE INDEX IF NOT EXISTS idx_metrics_samples_ts ON metrics_samples(ts);

      CREATE TABLE IF NOT EXISTS container_metrics_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        app_name TEXT NOT NULL,
        container_name TEXT NOT NULL,
        state TEXT NOT NULL,
        cpu_percent REAL NOT NULL,
        memory_mb REAL NOT NULL,
        memory_limit_mb REAL NOT NULL,
        pids INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_container_samples_ts ON container_metrics_samples(ts);
      CREATE INDEX IF NOT EXISTS idx_container_samples_app_ts ON container_metrics_samples(app_name, ts);
    `,
  },
  {
    id: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS secret_audit_events (
        event_id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        event TEXT NOT NULL,
        secret_id TEXT,
        fingerprint TEXT,
        status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_secret_audit_events_ts ON secret_audit_events(ts);
    `,
  },
  {
    id: 4,
    sql: `
      ALTER TABLE approvals ADD COLUMN payload_sha256 TEXT NOT NULL DEFAULT '';
    `,
  },
];

export function openDatabase(dbPath: string): KernelDB {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const appliedRows = db.prepare("SELECT id FROM schema_migrations").all() as Array<{ id: number }>;
  const applied = new Set(appliedRows.map((r) => Number(r.id)));
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run(m.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return db;
}

export function nextMessageSeq(db: KernelDB, sessionId: string): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE session_id = ?")
    .get(sessionId) as { max_seq: number };
  return Number(row.max_seq) + 1;
}

export function nextEventSeq(db: KernelDB, sessionId: string): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM turn_events WHERE session_id = ?")
    .get(sessionId) as { max_seq: number };
  return Number(row.max_seq) + 1;
}

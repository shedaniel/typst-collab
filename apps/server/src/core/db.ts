import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Ordered, append-only migrations; `PRAGMA user_version` records how many have been applied. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    main_file TEXT NOT NULL DEFAULT 'main.typ',
    file_count INTEGER NOT NULL DEFAULT 0,
    last_editor TEXT
  );
  CREATE TABLE yjs_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX yjs_updates_project ON yjs_updates(project_id, id);
  CREATE TABLE versions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    label TEXT,
    kind TEXT NOT NULL,
    author TEXT,
    file_count INTEGER NOT NULL,
    asset_count INTEGER NOT NULL,
    text_bytes INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    asset_hashes TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX versions_project ON versions(project_id, created_at);
  `,
  `
  CREATE TABLE activity (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    actor TEXT,
    actor_key TEXT NOT NULL DEFAULT '',
    path TEXT,
    detail TEXT,
    version_id TEXT,
    added INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX activity_project ON activity(project_id, at);
  CREATE INDEX activity_actor ON activity(project_id, actor_key, at);
  `,
  `
  CREATE TABLE agent_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    actor_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    from_path TEXT,
    data TEXT NOT NULL,
    added INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0,
    hashes TEXT
  );
  CREATE INDEX agent_changes_session ON agent_changes(project_id, session_id, id);
  `,
];

export function openDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.run(MIGRATIONS[v]!);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  return db;
}

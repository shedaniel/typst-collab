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
  // 4: accounts, sessions, ownership and sharing tables (docs/AUTH.md section 4). share_links / invites / api_tokens /
  // project_usage are created empty here and used by the later phases (P2-P4).
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    disabled INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    storage_quota_bytes INTEGER,
    max_projects INTEGER,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );
  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    guest_link_id TEXT,
    guest_name TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id, created_at);
  CREATE INDEX sessions_expires ON sessions(expires_at);
  ALTER TABLE projects ADD COLUMN owner_id TEXT REFERENCES users(id);
  CREATE INDEX projects_owner ON projects(owner_id);
  CREATE TABLE project_members (
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')),
    added_by TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE INDEX project_members_user ON project_members(user_id);
  CREATE TABLE share_links (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'commenter', 'editor')),
    label TEXT,
    require_account INTEGER NOT NULL DEFAULT 0,
    allow_clone INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    revoked_at INTEGER,
    max_uses INTEGER,
    use_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX share_links_project ON share_links(project_id);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT,
    kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'admin')),
    expires_at INTEGER NOT NULL,
    used_by TEXT,
    used_at INTEGER,
    note TEXT,
    project_id TEXT,
    project_role TEXT
  );
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
    project_id TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE project_usage (
    project_id TEXT PRIMARY KEY,
    asset_bytes INTEGER NOT NULL DEFAULT 0,
    text_bytes INTEGER NOT NULL DEFAULT 0,
    version_bytes INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor_user_id TEXT,
    actor_ip TEXT,
    kind TEXT NOT NULL,
    target TEXT,
    detail TEXT
  );
  CREATE INDEX audit_log_at ON audit_log(at);
  CREATE TABLE login_attempts (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    first_at INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 5: guests (share-link sessions) and clone permission
  `
  ALTER TABLE sessions ADD COLUMN guest_icon TEXT;
  ALTER TABLE sessions ADD COLUMN guest_color TEXT;
  CREATE INDEX sessions_link ON sessions(guest_link_id);
  ALTER TABLE share_links ADD COLUMN last_used_at INTEGER;
  ALTER TABLE project_members ADD COLUMN allow_clone INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX invites_created_by ON invites(created_by);
  `,
  // 6: invite creation time
  `
  ALTER TABLE invites ADD COLUMN created_at INTEGER;
  `,
  // 7: API tokens for MCP agents (docs/AUTH.md section 9)
  `
  ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER;
  ALTER TABLE api_tokens ADD COLUMN last_used_ip TEXT;
  CREATE INDEX api_tokens_user ON api_tokens(user_id, created_at);
  `,
  // 8: the project role \`manager\`. project_members.role had CHECK (role IN ('editor','commenter','viewer')), which SQLite cannot alter in place:
  // rebuild the table (same columns and rows, wider CHECK). Share links keep their narrower CHECK on purpose: a link can never grant manager.
  `
  CREATE TABLE project_members_new (
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('manager', 'editor', 'commenter', 'viewer')),
    added_by TEXT,
    created_at INTEGER NOT NULL,
    allow_clone INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, user_id)
  );
  INSERT INTO project_members_new (project_id, user_id, role, added_by, created_at, allow_clone)
    SELECT project_id, user_id, role, added_by, created_at, allow_clone FROM project_members;
  DROP TABLE project_members;
  ALTER TABLE project_members_new RENAME TO project_members;
  CREATE INDEX project_members_user ON project_members(user_id);
  `,
  // 9: author aliases ("assign old authorship to people"): non-destructive, server-enforced, per project (docs/AUTH.md section 17)
  `
  CREATE TABLE project_author_aliases (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    from_id TEXT NOT NULL,
    to_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    to_author_id TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, from_id),
    CHECK ((to_user_id IS NOT NULL) + (to_author_id IS NOT NULL) = 1)
  );
  CREATE INDEX project_author_aliases_user ON project_author_aliases(to_user_id);
  `,
];

export function openDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  migrate(db);
  return db;
}

/** Apply pending migrations (up to `target`, default all). Exported for upgrade tests. */
export function migrate(db: Database, target = MIGRATIONS.length): void {
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < target; v++) {
    db.transaction(() => {
      db.run(MIGRATIONS[v]!);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
}

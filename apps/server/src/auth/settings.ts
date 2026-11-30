import type { Database } from "bun:sqlite";

/** Key/value JSON settings (`settings` table). Always read through to SQLite (the admin CLI changes data behind the server). */
export class Settings {
  constructor(private db: Database) {}

  get<T = unknown>(key: string): T | undefined {
    const r = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    if (!r) return undefined;
    try { return JSON.parse(r.value) as T; } catch { return undefined; }
  }

  set(key: string, value: unknown) {
    this.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }
}

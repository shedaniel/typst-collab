import type { Database } from "bun:sqlite";
import type { ClientIdentity, ProjectSummary } from "@typst-collab/shared";

interface Row {
  id: string; name: string; created_at: number; updated_at: number; main_file: string; file_count: number; last_editor: string | null; owner_id: string | null;
}
const toSummary = (r: Row): ProjectSummary => ({
  id: r.id,
  name: r.name,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  mainFile: r.main_file,
  fileCount: r.file_count,
  lastEditor: r.last_editor ? (JSON.parse(r.last_editor) as ClientIdentity) : null,
});

export interface TouchInfo { updatedAt?: number; fileCount: number; mainFile: string; lastEditor?: ClientIdentity | null }

/** `projects` table access. */
export class ProjectsRepo {
  private q;
  constructor(private db: Database) {
    this.q = {
      get: db.query<Row, [string]>("SELECT * FROM projects WHERE id = ?"),
      exists: db.query<{ x: number }, [string]>("SELECT 1 AS x FROM projects WHERE id = ?"),
      list: db.query<Row, []>("SELECT * FROM projects ORDER BY updated_at DESC"),
      insert: db.query("INSERT INTO projects (id, name, created_at, updated_at, main_file, file_count, last_editor, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      rename: db.query("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?"),
      touch: db.query("UPDATE projects SET updated_at = COALESCE(?, updated_at), file_count = ?, main_file = ?, last_editor = COALESCE(?, last_editor) WHERE id = ?"),
    };
  }
  exists = (id: string) => this.q.exists.get(id) !== null;
  get = (id: string) => { const r = this.q.get.get(id); return r ? toSummary(r) : null; };
  list = () => this.q.list.all().map(toSummary);
  insert(p: ProjectSummary, ownerId: string | null = null) {
    this.q.insert.run(p.id, p.name, p.createdAt, p.updatedAt, p.mainFile, p.fileCount, p.lastEditor ? JSON.stringify(p.lastEditor) : null, ownerId);
  }
  rename = (id: string, name: string) => void this.q.rename.run(name, Date.now(), id);
  touch(id: string, t: TouchInfo) {
    this.q.touch.run(t.updatedAt ?? null, t.fileCount, t.mainFile, t.lastEditor ? JSON.stringify(t.lastEditor) : null, id);
  }
  /** Removes the project and all of its rows (Yjs log + versions). */
  delete(id: string) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM yjs_updates WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM versions WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM activity WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM agent_changes WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM project_members WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM project_author_aliases WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM sessions WHERE guest_link_id IN (SELECT id FROM share_links WHERE project_id = ?)").run(id);
      this.db.query("DELETE FROM share_links WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM project_usage WHERE project_id = ?").run(id);
      this.db.query("DELETE FROM projects WHERE id = ?").run(id);
    })();
  }
}

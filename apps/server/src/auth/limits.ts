import type { AuthService } from "./service";
import type { Principal } from "./types";

/**
 * THE hook for quotas (P3). Called before a project is created from scratch, imported from a ZIP or cloned, with what is about to be
 * added (`bytes`/`fileCount` when known up front: clone knows them, ZIP import is enforced while streaming). It must throw an
 * `AppError` (413/403 with a clear message) to refuse. Today it allows everything: no quota exists yet.
 */
export function assertCanCreateProject(_auth: AuthService, _principal: Principal, _usage: { kind: "create" | "import" | "clone"; bytes?: number; fileCount?: number }): void {
  // P3: owner storage (1 GiB default), projects per user, files per project, project size
}

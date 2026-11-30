import { Plus } from "lucide-react";
import { useAuth } from "~/lib/auth";
import { emptyProjectsText } from "./copy";

export function EmptyProjects({ onCreate }: { onCreate(): void; onPickTemplate(id: string): void }) {
  const accounts = useAuth((s) => s.mode === "accounts");
  return (
    <section className="empty">
      <p className="empty__quote">A blank page is a fine place to begin.</p>
      <p className="empty__text">{emptyProjectsText(accounts)}</p>
      <button type="button" className="btn btn--primary" onClick={onCreate}><Plus size={15} /> Create the first project</button>
    </section>
  );
}

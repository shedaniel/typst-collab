import { Plus } from "lucide-react";

export function EmptyProjects({ onCreate }: { onCreate(): void; onPickTemplate(id: string): void }) {
  return (
    <section className="empty">
      <p className="empty__quote">A blank page is a fine place to begin.</p>
      <p className="empty__text">Start from a template or an empty document. Everyone on your network can open it and type along, live.</p>
      <button type="button" className="btn btn--primary" onClick={onCreate}><Plus size={15} /> Create the first project</button>
    </section>
  );
}

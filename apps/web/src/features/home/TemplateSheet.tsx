import type { TemplateSummary } from "@typst-collab/shared";

/** A preview image when the server supplies one, otherwise a typographic sketch of the template. */
export function TemplateSheet({ template }: { template: TemplateSummary }) {
  const landscape = template.id === "slides";
  if (template.preview) {
    return <div className={`sheet${landscape ? " sheet--land" : ""}`}><img src={template.preview} alt={`${template.name} preview`} className="sheet__img" /></div>;
  }
  const lines = Array.from({ length: landscape ? 3 : 9 }, (_, i) => 62 + ((i * 37 + template.id.length * 13) % 38));
  return (
    <div className={`sheet sheet--sketch${landscape ? " sheet--land" : ""}`} aria-hidden="true">
      <div className="sheet__title">{template.name}</div>
      <div className="sheet__rule" />
      {lines.map((w, i) => <div key={i} className="sheet__line" style={{ width: `${w}%` }} />)}
    </div>
  );
}

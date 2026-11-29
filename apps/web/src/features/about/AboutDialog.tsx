import { useEffect, useState, type ReactNode } from "react";
import { Bot, Braces, Server, Users, Zap } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { api } from "~/lib/api";
import * as Art from "./art";
import { BADGES, GROUPS, type ArtKey } from "./features";
import "./about.css";

const ARTS: Record<ArtKey, ReactNode> = {
  completion: <Art.CompletionArt />, toolbar: <Art.ToolbarArt />, writing: <Art.WritingArt />, palette: <Art.PaletteArt />,
  coedit: <Art.CoEditArt />, presence: <Art.PresenceArt />, follow: <Art.FollowArt />, versions: <Art.VersionsArt />,
  stale: <Art.StaleArt />, navigate: <Art.NavigateArt />, assets: <Art.PackagesArt />, export: <Art.ExportArt />, templates: <Art.TemplatesArt />,
  tools: <Art.ToolsArt />, connect: <Art.ConnectArt />, compose: <Art.ComposeArt />, private: <Art.PrivateArt />,
};
const ICONS = { users: Users, braces: Braces, zap: Zap, bot: Bot, server: Server } as const;

export function AboutDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const [info, setInfo] = useState<{ version: string; typst: string } | null>(null);
  useEffect(() => {
    if (!open || info) return;
    let live = true;
    api.config().then((c) => live && setInfo({ version: c.version, typst: c.typstVersion })).catch(() => undefined);
    return () => { live = false; };
  }, [open, info]);

  let n = 0;
  return (
    <Dialog
      open={open} onClose={onClose} title="Typst Collab" width={1040} description="Built by shedaniel, with Claude."
      headerExtra={info && <div className="about__chips"><span className="about__pill tnum">v{info.version}</span><span className="about__pill tnum">Typst {info.typst}</span></div>}
    >
      <div className="about">
        <section className="about__hero">
          <div className="about__hero-copy">
            <h3 className="about__headline">The best way to write Typst together.</h3>
            <p className="about__sub">A self-hosted, real-time collaborative Typst editor with an IDE-grade editor, a live preview, version history and AI-agent access over MCP. Built for teams on an internal network.</p>
            <ul className="about__badges">
              {BADGES.map((b) => { const Icon = ICONS[b.icon]; return <li key={b.label}><Icon size={14} aria-hidden="true" />{b.label}</li>; })}
            </ul>
          </div>
          <Art.HeroArt />
        </section>

        {GROUPS.map((g) => (
          <section key={g.id} className="about__group" aria-labelledby={`about-${g.id}`}>
            <h3 id={`about-${g.id}`} className="about__group-title">{g.title}</h3>
            <div className="about__grid">
              {g.items.map((f) => (
                <article key={f.title} className="about__card" style={{ ["--i" as string]: n++ }}>
                  {ARTS[f.art]}
                  <h4 className="about__title">{f.title}</h4>
                  <p className="about__text">{f.text}</p>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

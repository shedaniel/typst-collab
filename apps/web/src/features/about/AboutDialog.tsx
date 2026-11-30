import { useEffect, useState, type ReactNode } from "react";
import { Bot, Braces, History, Server, Users, Zap } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { api } from "~/lib/api";
import { useAuth } from "~/lib/auth";
import * as Art from "./art";
import { BADGES, GROUPS, type ArtKey } from "./features";
import "./about.css";

const ARTS: Record<ArtKey, ReactNode> = {
  notes: <Art.NotesArt />, aicheck: <Art.AiCheckArt />, completion: <Art.CompletionArt />, toolbar: <Art.ToolbarArt />, math: <Art.MathArt />, paste: <Art.PasteArt />, bib: <Art.BibArt />,
  structure: <Art.StructureArt />, writing: <Art.WritingArt />, find: <Art.FindArt />,
  coedit: <Art.CoEditArt />, presence: <Art.PresenceArt />, follow: <Art.FollowArt />, comments: <Art.CommentsArt />, authorship: <Art.AuthorshipArt />,
  activity: <Art.ActivityArt />, versions: <Art.VersionsDiffArt />,
  stale: <Art.StaleArt />, source: <Art.SourceArt />, ptools: <Art.PageToolsArt />, export: <Art.ExportArt />, assets: <Art.PackagesArt />, templates: <Art.TemplatesArt />,
  tools: <Art.ToolsArt />, connect: <Art.ConnectArt />, snapshots: <Art.SnapshotArt />, review: <Art.ReviewArt />, agentAuthors: <Art.AgentAuthorsArt />,
  compose: <Art.ComposeArt />, tailnet: <Art.TailnetArt />, private: <Art.PrivateArt />, update: <Art.UpdateArt />,
  roles: <Art.RolesArt />, links: <Art.LinksArt />, guests: <Art.GuestsArt />, invites: <Art.InvitesArt />, copy: <Art.CopyArt />, admin: <Art.AdminArt />, quotas: <Art.QuotaArt />, tokens: <Art.TokensArt />,
};
const ICONS = { users: Users, braces: Braces, zap: Zap, bot: Bot, history: History, server: Server } as const;

export function AboutDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const [info, setInfo] = useState<{ version: string; typst: string } | null>(null);
  useEffect(() => {
    if (!open || info) return;
    let live = true;
    api.config().then((c) => live && setInfo({ version: c.version, typst: c.typstVersion })).catch(() => undefined);
    return () => { live = false; };
  }, [open, info]);

  const accounts = useAuth((s) => s.mode === "accounts");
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
            <p className="about__sub">A self-hosted, real-time collaborative Typst editor: language-server editing, a live preview in the browser, comments and authorship colours, version history with page diffs, and an MCP server so AI agents work in the same document. It runs on your own machine or tailnet.</p>
            <ul className="about__badges">
              {BADGES.map((b) => { const Icon = ICONS[b.icon]; return <li key={b.label}><Icon size={14} aria-hidden="true" />{b.label}</li>; })}
            </ul>
          </div>
          <Art.HeroArt />
        </section>

        {GROUPS.filter((g) => !g.hidden && (!g.accountsOnly || accounts)).map((g) => (
          <section key={g.id} className="about__group" aria-labelledby={`about-${g.id}`}>
            <h3 id={`about-${g.id}`} className="about__group-title">{g.title}</h3>
            <div className="about__grid">
              {g.items.map((f) => (
                <article key={f.title} className="about__card" style={{ ["--i" as string]: n++ }}>
                  {f.art === "private" ? <Art.PrivateArt accounts={accounts} /> : ARTS[f.art]}
                  <h4 className="about__title">{f.title}</h4>
                  <p className="about__text">{f.text}{f.mode ? ` ${accounts ? f.mode.accounts : f.mode.none}` : ""}</p>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

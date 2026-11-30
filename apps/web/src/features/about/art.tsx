import type { ReactNode } from "react";
import { Avatar } from "~/ui/Avatar";

/* Small illustrations in the app's own visual language: paper, ink, teal. Built from tokens, so they follow the theme. */

const you = { name: "You", icon: "otter", color: "#2563eb" } as const;
const ada = { name: "Ada", icon: "fox", color: "#d97706" } as const;
const bot = { name: "Claude (agent)", icon: "robot", color: "#475569" } as const;
const kai = { name: "Kai", icon: "owl", color: "#059669" } as const;

const Lines = ({ widths, tone = "ink" }: { widths: number[]; tone?: "ink" | "accent" }) => (
  <div className="art__lines">{widths.map((w, i) => <i key={i} className={`art__line art__line--${tone}`} style={{ width: `${w}%` }} />)}</div>
);

export function SplitArt() {
  return (
    <div className="art art--split" aria-hidden="true">
      <div className="art__pane art__pane--code">
        <Lines widths={[62, 40, 78, 55, 70]} />
        <span className="art__caret" />
        <span className="art__flag" style={{ background: ada.color }}>Ada</span>
      </div>
      <div className="art__pane art__pane--page">
        <div className="art__page"><b className="art__h" /><Lines widths={[100, 92, 96, 60]} /></div>
        <span className="art__live">live</span>
      </div>
    </div>
  );
}

export function PresenceArt() {
  return (
    <div className="art art--people" aria-hidden="true">
      {[[you, "192.168.1.21"], [ada, "10.0.4.7"], [kai, "fe80::1ff:fe23"]].map(([id, ip]) => (
        <div key={(id as typeof you).name} className="art__person">
          <Avatar identity={id as typeof you} size={26} />
          <span className="art__who"><b>{(id as typeof you).name}</b><small>{ip as string}</small></span>
        </div>
      ))}
    </div>
  );
}

export function CompletionArt() {
  return (
    <div className="art art--complete" aria-hidden="true">
      <code className="art__code">#set <span className="art__typed">te</span><span className="art__caret art__caret--inline" /></code>
      <div className="art__popup">
        {[["text", "(font, size, …)", true], ["terms", "(…)", false], ["table", "(columns, …)", false]].map(([n, d, on]) => (
          <div key={n as string} className={`art__opt${on ? " is-on" : ""}`}><span><u>{(n as string).slice(0, 2)}</u>{(n as string).slice(2)}</span><small>{d as string}</small></div>
        ))}
      </div>
    </div>
  );
}

export function AssetsArt() {
  return (
    <div className="art art--assets" aria-hidden="true">
      <div className="art__drop"><span className="art__file">chart.png</span><span className="art__file art__file--font">Fraunces.otf</span><small>Drop to add</small></div>
      <div className="art__specimen"><b>Aa</b><small>Fraunces</small></div>
    </div>
  );
}

export function VersionsArt() {
  return (
    <div className="art art--diff" aria-hidden="true">
      <div className="art__col"><small>Saved 9:41</small><i className="art__row" /><i className="art__row art__row--del" /><i className="art__row" /></div>
      <div className="art__col"><small>Now</small><i className="art__row" /><i className="art__row art__row--add" /><i className="art__row art__row--add art__row--short" /></div>
    </div>
  );
}

export function AgentArt() {
  return (
    <div className="art art--agent" aria-hidden="true">
      <div className="art__people-row"><Avatar identity={you} size={22} /><Avatar identity={bot} size={22} /><small>editing together</small></div>
      <div className="art__page art__page--wide"><Lines widths={[90, 70]} /><Lines widths={[84, 55]} tone="accent" /></div>
      <div className="art__banner"><span>3 changes by Claude</span><b>Review</b></div>
    </div>
  );
}

export function ExportArt() {
  return (
    <div className="art art--export" aria-hidden="true">
      {["PDF/A", "PDF/UA", "PNG", "SVG", "ZIP"].map((l, i) => <span key={l} className={`art__chip${i === 0 ? " is-on" : ""}`}>{l}</span>)}
      <span className="art__range">pages 2-5, 8</span>
    </div>
  );
}

export function TemplatesArt() {
  return (
    <div className="art art--templates" aria-hidden="true">
      {["Article", "CV", "Slides"].map((n, i) => (
        <div key={n} className={`art__tpl art__tpl--${i}`}><b>{n}</b><Lines widths={i === 2 ? [70, 40] : [100, 88, 94, 60]} /></div>
      ))}
    </div>
  );
}

export function WritingArt() {
  return (
    <div className="art art--writing" aria-hidden="true">
      <p className="art__prose">A <span className="art__squiggle">recieved</span> draft, <span className="art__mark">commented</span>.</p>
      <div className="art__meta"><span className="art__chip">1,240 words</span><span className="art__share" aria-hidden="true"><i style={{ flexGrow: 5, background: you.color }} /><i style={{ flexGrow: 3, background: ada.color }} /><i style={{ flexGrow: 2, background: bot.color }} /></span></div>
    </div>
  );
}

export function PaletteArt() {
  return (
    <div className="art art--palette" aria-hidden="true">
      <div className="art__input">&gt; format</div>
      {[["Format document", "⇧⌥F"], ["Find in project", "⇧⌘F"], ["Export PDF", ""]].map(([l, k], i) => (
        <div key={l} className={`art__opt${i === 0 ? " is-on" : ""}`}><span>{l}</span>{k && <kbd>{k}</kbd>}</div>
      ))}
    </div>
  );
}

export type ArtNode = ReactNode;

export function HeroArt() {
  return (
    <div className="hero-art" aria-hidden="true">
      <div className="hero-art__bar"><Avatar identity={you} size={18} /><Avatar identity={ada} size={18} /><Avatar identity={kai} size={18} /><span className="hero-art__saved">All changes saved</span></div>
      <div className="hero-art__panes">
        <div className="hero-art__code">
          <Lines widths={[44, 70, 58]} /><i className="art__h hero-art__sec" />
          <Lines widths={[82, 66, 74, 52]} />
          <span className="hero-art__cursor" style={{ background: ada.color, top: 52, left: "62%" }}><em style={{ background: ada.color }}>Ada</em></span>
          <span className="hero-art__cursor" style={{ background: kai.color, top: 92, left: "38%" }}><em style={{ background: kai.color }}>Kai</em></span>
        </div>
        <div className="hero-art__page"><b className="art__h" /><Lines widths={[100, 94, 98, 62]} /><div className="hero-art__fig" /><Lines widths={[96, 70]} /></div>
      </div>
    </div>
  );
}

export function ToolbarArt() {
  return (
    <div className="art art--toolbar" aria-hidden="true">
      <div className="art__tools">{["B", "I", "U", "H", "≡", "∑", "▦"].map((g, i) => <span key={g} className={`art__tool${i === 0 ? " is-on" : ""}`}>{g}</span>)}</div>
      <div className="art__grid">{Array.from({ length: 6 }, (_, i) => <i key={i} className={i < 3 ? "is-head" : ""} />)}</div>
    </div>
  );
}

export function CoEditArt() {
  return (
    <div className="art art--coedit" aria-hidden="true">
      <div className="art__page art__page--fill"><Lines widths={[88, 70, 80]} />
        <span className="art__mini-cursor" style={{ background: ada.color, top: 14, left: "58%" }} />
        <span className="art__mini-cursor" style={{ background: kai.color, top: 38, left: "34%" }} />
      </div>
      <span className="art__chip art__chip--float">Syncing</span>
    </div>
  );
}

export function FollowArt() {
  return (
    <div className="art art--follow" aria-hidden="true">
      <div className="art__banner art__banner--follow"><Avatar identity={ada} size={16} /><span>Following Ada</span><b>Stop</b></div>
      <div className="art__page art__page--fill"><Lines widths={[90, 64]} /><Lines widths={[76, 88]} tone="accent" /></div>
    </div>
  );
}

export function StaleArt() {
  return (
    <div className="art art--stale" aria-hidden="true">
      <div className="art__page art__page--fill art__page--dim"><b className="art__h" /><Lines widths={[100, 88, 94]} /></div>
      <span className="art__toast">unknown variable: ima</span>
      <span className="art__badge">Showing last successful compile</span>
    </div>
  );
}

export function NavigateArt() {
  return (
    <div className="art art--nav" aria-hidden="true">
      <div className="art__page art__page--fill"><Lines widths={[92, 70]} /><span className="art__link">See Section 3 on page 4</span></div>
      <div className="art__zoombar"><span>−</span><b>100%</b><span>+</span><span className="art__back">Back</span></div>
    </div>
  );
}

export function PackagesArt() {
  return (
    <div className="art art--packages" aria-hidden="true">
      <div className="art__drop art__drop--sm"><span className="art__file">logo.svg</span><span className="art__file art__file--font">Inter.ttf</span></div>
      <div className="art__pkgs"><code>@preview/cetz:0.3</code><code>@preview/tablex:0.0.9</code><small>cached proxy</small></div>
    </div>
  );
}

export function ToolsArt() {
  return (
    <div className="art art--tools" aria-hidden="true">
      {["read_file", "replace_lines", "compile", "render_page", "locate", "add_comment"].map((t) => <code key={t} className="art__tool-name">{t}</code>)}
      <small className="art__count">37 tools</small>
    </div>
  );
}

export function ConnectArt() {
  return (
    <div className="art art--connect" aria-hidden="true">
      <div className="art__clients">{["Claude Code", "Claude Desktop", "Cursor", "Codex", "Antigravity", "Gemini CLI", "VS Code"].map((c) => <b key={c} className="art__tag">{c}</b>)}</div>
      <div className="art__people-row"><Avatar identity={bot} size={20} /><small>agent connected</small></div>
    </div>
  );
}

export function ComposeArt() {
  return (
    <div className="art art--compose" aria-hidden="true">
      <div className="art__svc"><b>app</b><small>bun + tinymist</small></div>
      <span className="art__join" />
      <div className="art__svc"><b>minio</b><small>S3 storage</small></div>
      <span className="art__coolify">Coolify-ready</span>
    </div>
  );
}

export function PrivateArt({ accounts }: { accounts?: boolean }) {
  return (
    <div className="art art--private" aria-hidden="true">
      <div className="art__net"><b>your network</b><div className="art__people-row"><Avatar identity={you} size={20} /><Avatar identity={ada} size={20} /><Avatar identity={kai} size={20} /></div><small>{accounts ? "accounts and roles · no outside calls" : "no accounts · no outside calls"}</small></div>
    </div>
  );
}

/* ---- added with the later features ---- */

export function MathArt() {
  return (
    <div className="art art--math" aria-hidden="true">
      <div className="art__symgrid">{["α", "β", "Σ", "∫", "≤", "→", "∞", "∂"].map((s) => <i key={s}>{s}</i>)}</div>
      <div className="art__eq"><code className="art__code">$ sum_(i=1)^n i $</code><b>Σᵢ i</b><small>{"from LaTeX: \\sum_i i"}</small></div>
    </div>
  );
}

export function PasteArt() {
  return (
    <div className="art art--paste" aria-hidden="true">
      <div className="art__srcs">{["HTML", "Markdown", "Cells"].map((s) => <span key={s} className="art__chip">{s}</span>)}</div>
      <span className="art__arrow">→</span>
      <div className="art__codebox"><code>= Results</code><code>- first item</code><code>*bold* and _it_</code></div>
    </div>
  );
}

export function NotesArt() {
  return (
    <div className="art art--notes" aria-hidden="true">
      <div className="art__codebox"><code>## Field notes</code><code>- [x] sample soil</code><code>- [ ] check **logger**</code><code>| site | pH |</code></div>
      <span className="art__arrow">→</span>
      <div className="art__page art__page--notes">
        <b className="art__note-h">Field notes</b>
        <span className="art__task is-done"><i />sample soil</span>
        <span className="art__task"><i />check <b>logger</b></span>
        <span className="art__tbl"><u>site</u><u>pH</u><i>A</i><i>6.8</i></span>
      </div>
    </div>
  );
}

export function AiCheckArt() {
  return (
    <div className="art art--aicheck" aria-hidden="true">
      <div className="art__meter"><i style={{ width: "38%" }} /></div>
      <span className="art__meter-l">38% likely AI</span>
      <span className="art__flag">Furthermore, leveraging innovative strategies…</span>
      <span className="art__plain">I got home, my feet hurt.</span>
    </div>
  );
}

export function BibArt() {
  return (
    <div className="art art--bib" aria-hidden="true">
      <div className="art__addbar"><span>10.1145/3292500.3330701</span><b>Add</b></div>
      {[["Vaswani et al. (2017)", "cited 3x"], ["Knuth (1984)", "cited 1x"]].map(([t, c], i) => (
        <div key={t} className={`art__ref${i === 0 ? " is-on" : ""}`}><span>{t}</span><small>{c}</small></div>
      ))}
    </div>
  );
}

export function StructureArt() {
  return (
    <div className="art art--structure" aria-hidden="true">
      {[[0, "Introduction"], [1, "Background"], [1, "Method"], [0, "Results"]].map(([d, t], i) => (
        <div key={t as string} style={{ display: "contents" }}>
          <div className={`art__node${i === 2 ? " is-lift" : ""}`} style={{ marginLeft: (d as number) * 14 }}><i className="art__grip" /><span>{t as string}</span></div>
          {i === 2 && <span className="art__drop-line" />}
        </div>
      ))}
    </div>
  );
}

export function FindArt() {
  return (
    <div className="art art--find" aria-hidden="true">
      <div className="art__findbar"><span className="art__field">the<em className="art__toggles"><u className="is-on">Aa</u><u>ab</u><u>.*</u></em></span><small>3 of 12</small></div>
      <div className="art__findbar"><span className="art__field art__field--rep">THE</span><b className="art__btn">Replace</b></div>
      <p className="art__prose art__prose--sm">…and <span className="art__mark art__mark--on">the</span> answers of <span className="art__mark">the</span> study</p>
    </div>
  );
}

export function CommentsArt() {
  return (
    <div className="art art--comments" aria-hidden="true">
      <p className="art__prose art__prose--sm">We <span className="art__mark">recieved</span> the results.</p>
      <div className="art__thread"><Avatar identity={ada} size={18} /><span className="art__who"><b>Ada</b><small>Suggest: received</small></span><b className="art__btn art__btn--on">Accept</b></div>
      <span className="art__pin" />
    </div>
  );
}

export function AuthorshipArt() {
  return (
    <div className="art art--authors" aria-hidden="true">
      {[[you.color, 70], [ada.color, 52], [bot.color, 64]].map(([c, w], i) => <div key={i} className="art__tint" style={{ ["--ac" as string]: c as string }}><i style={{ width: `${w}%` }} /></div>)}
      <div className="art__legend"><span><i style={{ background: you.color }} />You</span><span><i style={{ background: ada.color }} />Ada</span><span><i className="is-bot" style={{ background: bot.color }} />claude-code</span></div>
    </div>
  );
}

export function ActivityArt() {
  return (
    <div className="art art--activity" aria-hidden="true">
      {([[ada, "edited main.typ", "2m"], [bot, "agent session, 3 files", "9m"], [kai, "restored a version", "1h"]] as const).map(([id, t, w]) => (
        <div key={t} className="art__event"><Avatar identity={id} size={18} /><span>{t}</span><small>{w}</small></div>
      ))}
    </div>
  );
}

export function VersionsDiffArt() {
  return (
    <div className="art art--diff" aria-hidden="true">
      <div className="art__col"><small>Text</small><i className="art__row" /><i className="art__row art__row--del" /><i className="art__row art__row--add" /></div>
      <div className="art__col art__col--pages"><small>Pages</small><div className="art__pgs"><span className="art__pg"><i /></span><span className="art__pg is-changed"><i /></span></div></div>
    </div>
  );
}

export function SourceArt() {
  return (
    <div className="art art--source" aria-hidden="true">
      <div className="art__page art__page--fill"><b className="art__h" /><Lines widths={[100, 90, 96]} /><span className="art__target" /><Lines widths={[84, 60]} /></div>
      <div className="art__mapped"><code className="art__code">main.typ:42</code><small>click a line, land on its source</small></div>
    </div>
  );
}

export function PageToolsArt() {
  return (
    <div className="art art--ptools" aria-hidden="true">
      <div className="art__thumbs">{[0, 1, 2].map((i) => <span key={i} className={`art__thumb${i === 1 ? " is-on" : ""}`} />)}</div>
      <div className="art__page art__page--fill art__page--guides"><span className="art__ruler" /><b className="art__h" /><Lines widths={[100, 94, 98, 60]} /></div>
    </div>
  );
}

export function SnapshotArt() {
  return (
    <div className="art art--snap" aria-hidden="true">
      {[["Before claude-code", true, "9:41"], ["Named: draft 2", false, "9:12"], ["Auto-saved", false, "8:50"]].map(([t, bot_, w]) => (
        <div key={t as string} className={`art__ver${bot_ ? " is-on" : ""}`}>{bot_ ? <Avatar identity={bot} size={16} /> : <i className="art__dot" />}<span>{t as string}</span><small>{w as string}</small></div>
      ))}
    </div>
  );
}

export function ReviewArt() {
  return (
    <div className="art art--review" aria-hidden="true">
      {["Intro.typ  +4 -1", "Method.typ  +12 -3"].map((t, i) => (
        <div key={t} className="art__hunk"><span><i className="art__row art__row--del art__row--short" /><i className="art__row art__row--add" /></span><small>{t}</small><b className={`art__btn${i === 0 ? " art__btn--on" : ""}`}>Revert</b></div>
      ))}
    </div>
  );
}

export function AgentAuthorsArt() {
  return (
    <div className="art art--agentau" aria-hidden="true">
      {[["claude-code", "#0d9488", 62], ["codex", "#7c3aed", 38]].map(([n, c, p]) => (
        <div key={n as string} className="art__au"><Avatar identity={{ name: n as string, icon: "robot", color: c as string }} size={18} /><span>{n as string}<em>agent</em></span><i style={{ width: `${p}%`, background: c as string }} /><small>{p as number}%</small></div>
      ))}
    </div>
  );
}

export function TailnetArt() {
  return (
    <div className="art art--tailnet" aria-hidden="true">
      <div className="art__net"><b>tailnet only</b><div className="art__devices">{["laptop", "phone", "agent"].map((d) => <span key={d} className="art__device">{d}</span>)}</div><small>no published ports</small></div>
    </div>
  );
}

export function UpdateArt() {
  return (
    <div className="art art--update" aria-hidden="true">
      <div className="art__toast"><span className="art__spin" /><span className="art__who"><b>A new version is available</b><small>Reload to update.</small></span><span className="art__later">Later</span><b className="art__btn art__btn--on">Reload</b></div>
    </div>
  );
}

/* ---- Sharing and accounts ---- */

export function RolesArt() {
  const rows = [["Owner", "owner", "owns, transfers, deletes"], ["Admin", "manager", "manages sharing"], ["Editor", "editor", "edits the text"], ["Commenter", "commenter", "comments, suggests"], ["Viewer", "viewer", "reads, exports"]] as const;
  return (
    <div className="art art--roles" aria-hidden="true">
      {rows.map(([label, tone, what]) => <div key={label} className="art__role"><b className={`art__tag art__tag--${tone}`}>{label}</b><span>{what}</span></div>)}
    </div>
  );
}

export function LinksArt() {
  return (
    <div className="art art--links" aria-hidden="true">
      <div className="art__linkrow"><b className="art__tag art__tag--editor">Editor</b><span className="art__who"><b>Reviewers</b><small>expires in 6 days · 3 uses</small></span><b className="art__btn">Revoke</b></div>
      <div className="art__linkrow is-off"><b className="art__tag art__tag--viewer">Viewer</b><span className="art__who"><b>Handout</b><small>revoked</small></span></div>
      <div className="art__url"><span>…/s/k3Qx9</span><b className="art__btn art__btn--on">Copy link</b></div>
    </div>
  );
}

export function GuestsArt() {
  return (
    <div className="art art--guests" aria-hidden="true">
      <div className="art__people-row">
        <span className="art__guest"><Avatar identity={ada} size={26} /><b className="art__tag art__tag--guest">Guest</b></span>
        <span className="art__guest"><Avatar identity={kai} size={26} /><b className="art__tag art__tag--guest">Guest</b></span>
      </div>
      <p className="art__prose art__prose--sm">No account. A name and a colour, and you are in.</p>
    </div>
  );
}

export function InvitesArt() {
  return (
    <div className="art art--invites" aria-hidden="true">
      <div className="art__invite"><span className="art__who"><b>Ada invited you</b><small>and added you to “Thesis” as Editor</small></span></div>
      <div className="art__fields"><span className="art__field">username</span><span className="art__field">password</span></div>
      <b className="art__btn art__btn--on art__btn--wide">Create account</b>
    </div>
  );
}

export function CopyArt() {
  return (
    <div className="art art--copy" aria-hidden="true">
      <div className="art__sheet"><Lines widths={[80, 60, 70]} /></div>
      <b className="art__to">→</b>
      <div className="art__sheet art__sheet--mine"><Lines widths={[80, 60, 70]} tone="accent" /><small>Thesis (copy)</small></div>
    </div>
  );
}

export function AdminArt() {
  return (
    <div className="art art--admin" aria-hidden="true">
      {([[ada, "Ada", "Admin"], [kai, "Kai", "User"], [you, "You", "User"]] as const).map(([id, n, r]) => (
        <div key={n} className="art__event"><Avatar identity={id} size={18} /><span>{n}</span><b className="art__tag art__tag--viewer">{r}</b></div>
      ))}
    </div>
  );
}

export function QuotaArt() {
  return (
    <div className="art art--quota" aria-hidden="true">
      {([["Storage", "412 MB of 1 GB", 40, ""], ["Almost full", "930 MB of 1 GB", 91, "is-high"], ["Full", "1 GB of 1 GB", 100, "is-full"]] as const).map(([l, t, w, c]) => (
        <div key={l} className={`art__meter ${c}`}><span><b>{l}</b><small>{t}</small></span><i><u style={{ width: `${w}%` }} /></i></div>
      ))}
    </div>
  );
}

export function TokensArt() {
  return (
    <div className="art art--tokens" aria-hidden="true">
      <div className="art__linkrow"><b className="art__tag art__tag--editor">Write</b><span className="art__who"><b>claude-code</b><small>used 2m ago · 30 days</small></span><b className="art__btn">Revoke</b></div>
      <div className="art__url"><span>tcp_9fQ…k2x</span><b className="art__btn art__btn--on">Copy token</b></div>
      <div className="art__event"><Avatar identity={bot} size={18} /><span>claude-code (agent) — shedaniel</span></div>
    </div>
  );
}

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
      {["PDF/A", "PNG", "SVG", "ZIP"].map((l, i) => <span key={l} className={`art__chip${i === 0 ? " is-on" : ""}`}>{l}</span>)}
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
      <div className="art__meta"><span className="art__chip">1,240 words</span><span className="art__bubble">Tighten this?</span></div>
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
      {["read_file", "edit_file", "compile", "render_page"].map((t) => <code key={t} className="art__tool-name">{t}</code>)}
    </div>
  );
}

export function ConnectArt() {
  return (
    <div className="art art--connect" aria-hidden="true">
      <code className="art__cmd">claude mcp add --transport http typst-collab http://…/mcp</code>
      <div className="art__people-row"><Avatar identity={bot} size={20} /><small>agent connected, no token needed</small></div>
    </div>
  );
}

export function ComposeArt() {
  return (
    <div className="art art--compose" aria-hidden="true">
      <div className="art__svc"><b>app</b><small>bun + tinymist</small></div>
      <span className="art__join" />
      <div className="art__svc"><b>minio</b><small>S3 storage</small></div>
    </div>
  );
}

export function PrivateArt() {
  return (
    <div className="art art--private" aria-hidden="true">
      <div className="art__net"><b>your network</b><div className="art__people-row"><Avatar identity={you} size={20} /><Avatar identity={ada} size={20} /><Avatar identity={kai} size={20} /></div><small>no accounts · no outside calls</small></div>
    </div>
  );
}

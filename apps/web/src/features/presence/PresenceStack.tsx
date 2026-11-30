import { useRef, useState } from "react";
import { Copy, Eye, EyeOff, Globe, FileText } from "lucide-react";
import { ContextMenu } from "~/ui/Menu";
import { basename } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Popover } from "~/ui/Popover";
import { toast } from "~/lib/toasts";
import { formatIp } from "~/lib/ip";
import { isAccounts } from "~/lib/auth";
import { useWorkspace } from "~/features/workspace/store";
import type { Collaborator } from "~/features/collab/hooks";
import "./presence.css";

const MAX = 5;

export function PresenceStack({ people }: { people: Collaborator[] }) {
  const shown = people.slice(0, MAX);
  const rest = people.slice(MAX);
  return (
    <div className="pstack" role="group" aria-label={`${people.length} ${people.length === 1 ? "person" : "people"} in this project`}>
      {shown.map((p) => <PersonAvatar key={p.clientId} person={p} />)}
      {rest.length > 0 && <MoreButton people={rest} />}
    </div>
  );
}

function PersonAvatar({ person }: { person: Collaborator }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const following = useWorkspace((s) => s.following === person.clientId);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const toggleFollow = () => useWorkspace.getState().follow(following ? null : person.clientId);
  const show = () => { window.clearTimeout(timer.current); setOpen(true); };
  const hide = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 140); };
  return (
    <>
      <button
        ref={ref} type="button" className={`pstack__item${person.isSelf ? " is-self" : ""}${following ? " is-followed" : ""}`} aria-label={`${person.user.name}${person.user.guest ? " (guest)" : ""}${person.isSelf ? " (you)" : ""}, ${formatIp(person.user.ip, person.isSelf).text}`}
        aria-expanded={open} onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide} onClick={() => { if (!person.isSelf) toggleFollow(); else setOpen((o) => !o); }}
        onContextMenu={(e) => { e.preventDefault(); setOpen(false); setMenu({ x: e.clientX, y: e.clientY }); }}
      >
        <Avatar identity={person.user} size={26} ring live />
        <span className="pstack__dot" style={{ background: person.user.color }} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="bottom" role="tooltip" className="pcard">
        <div onPointerEnter={show} onPointerLeave={hide}><PersonCard person={person} /></div>
      </Popover>
      <ContextMenu
        point={menu} onClose={() => setMenu(null)}
        items={[
          ...(person.isSelf ? [] : [{ id: "follow", label: following ? "Stop following" : "Follow cursor", icon: following ? <EyeOff size={14} /> : <Eye size={14} />, onSelect: toggleFollow }]),
          { id: "file", label: person.file ? `Open ${basename(person.file)}` : "Not in a file", disabled: !person.file, onSelect: () => person.file && useWorkspace.getState().open(person.file, { pin: true }) },
          { separator: true },
          ...(person.user.ip || !isAccounts() ? [{ id: "ip", label: "Copy IP address", disabled: !person.user.ip, onSelect: () => person.user.ip && void navigator.clipboard?.writeText(person.user.ip) }] : []),
          { id: "name", label: "Copy name", onSelect: () => void navigator.clipboard?.writeText(person.user.name) },
        ]}
      />
    </>
  );
}

export function PersonCard({ person }: { person: Collaborator }) {
  const open = useWorkspace((s) => s.open);
  const following = useWorkspace((s) => s.following === person.clientId);
  const { user } = person;
  const ip = formatIp(user.ip, person.isSelf);
  const copyIp = () => { if (user.ip) void navigator.clipboard?.writeText(user.ip).then(() => toast.info("Address copied", user.ip)); };
  return (
    <div className="pcard__body">
      <div className="pcard__head">
        <Avatar identity={user} size={40} live />
        <div className="pcard__who">
          <div className="pcard__name">{user.name}{person.isSelf && <span className="badge badge--accent">You</span>}{user.kind === "agent" && <span className="badge">AI agent</span>}{user.guest && <span className="badge" title="Joined with a link, without an account">Guest</span>}</div>
          {user.kind === "agent" && user.ownerName && <div className="pcard__owner">Works for {user.ownerName}</div>}
          {(user.ip || !isAccounts()) && <button type="button" className="pcard__ip" onClick={copyIp} disabled={!user.ip} title="Copy IP address">
            <Globe size={12} aria-hidden="true" /><span className="tnum" title={ip.full || undefined}>{ip.text}{ip.hint && <em className="pcard__hint"> · {ip.hint}</em>}</span>{user.ip && <Copy size={11} aria-hidden="true" />}
          </button>}
        </div>
      </div>
      <div className="pcard__file">
        {person.file ? (
          <button type="button" className="pcard__goto" onClick={() => open(person.file!)}><FileText size={13} aria-hidden="true" /> Editing <strong>{basename(person.file)}</strong></button>
        ) : <span className="pcard__idle">Not in a file right now</span>}
      </div>
      {!person.isSelf && person.file && <button type="button" className="btn btn--sm" onClick={() => open(person.file!, { pin: true })}>Jump to their file</button>}
      {!person.isSelf && (
        <button type="button" className={`btn btn--sm${following ? "" : " btn--primary"}`} onClick={() => useWorkspace.getState().follow(following ? null : person.clientId)}>
          {following ? "Stop following" : "Follow cursor"}
        </button>
      )}
    </div>
  );
}

function MoreButton({ people }: { people: Collaborator[] }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={ref} type="button" className="pstack__more" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>+{people.length}</button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="bottom-end" className="pcard pcard--list" label="More collaborators">
        {people.map((p) => <PersonCard key={p.clientId} person={p} />)}
      </Popover>
    </>
  );
}

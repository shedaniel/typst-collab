import { useEffect, useState } from "react";
import { Check, CloudOff, RefreshCw } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useConnection } from "~/features/collab/hooks";
import { Tip } from "~/ui/Tooltip";
import { useBoot } from "~/features/preview/bootStore";
import { DROPPED_TTL_MS, useStorageNotice } from "~/features/auth/storageNotice";
import { STORAGE_REASON_TEXT } from "~/lib/limits";

const READY = ["connecting", "open", "closing", "closed"];


/** Saved / Syncing / Offline. Edits sync continuously; this tells people when that is not true. */
export function SaveIndicator({ session }: { session: CollabSession }) {
  const { status, synced, quiet } = useConnection(session);
  const [busy, setBusy] = useState(false);
  const dropped = useStorageNotice((n) => n.dropped);
  const [, tick] = useState(0);
  useEffect(() => { if (!dropped) return; const t = window.setInterval(() => tick((n) => n + 1), 1000); const stop = window.setTimeout(() => window.clearInterval(t), DROPPED_TTL_MS + 1500); return () => { window.clearInterval(t); window.clearTimeout(stop); }; }, [dropped]);

  useEffect(() => {
    let t = 0;
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === session.provider) return; // remote changes are not ours to sync
      setBusy(true);
      window.clearTimeout(t);
      t = window.setTimeout(() => setBusy(false), 700);
    };
    session.doc.on("update", onUpdate);
    return () => { session.doc.off("update", onUpdate); window.clearTimeout(t); };
  }, [session]);

  const offlinePreview = useBoot((b) => b.state.offline);
  const ws = session.provider.ws;
  const desc = [
    `WebSocket: ${status}${ws ? ` (${READY[ws.readyState] ?? ws.readyState})` : " (no socket yet)"}`,
    `Document synced: ${synced ? "yes" : "no"}`,
    session.provider.url ? `Endpoint: ${session.provider.url}` : "",
    offlinePreview ? "The preview is compiling from the document as loaded." : "",
  ].filter(Boolean).join("\n");
  const unsaved = dropped && Date.now() - dropped.at < DROPPED_TTL_MS ? STORAGE_REASON_TEXT[dropped.reason] : null;
  const body = status === "disconnected" && quiet ? <span className="sb-save sb-save--busy" role="status"><RefreshCw size={12} className="spin" aria-hidden="true" /> Syncing</span> : unsaved ? <span className="sb-save sb-save--off" role="alert"><CloudOff size={12} aria-hidden="true" /> {unsaved}</span>
    : status === "disconnected" ? <span className="sb-save sb-save--off" role="status"><CloudOff size={12} aria-hidden="true" /> Offline, edits are kept</span>
    : status === "connecting" || !synced || busy || quiet ? <span className="sb-save sb-save--busy" role="status"><RefreshCw size={12} className="spin" aria-hidden="true" /> Syncing</span>
    : <span className="sb-save" role="status"><Check size={12} aria-hidden="true" /> All changes saved</span>;
  return <Tip label="Connection" desc={desc} side="top">{body}</Tip>;
}

import { useEffect, useState } from "react";
import { Check, CloudOff, RefreshCw } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useConnection } from "~/features/collab/hooks";

/** Saved / Syncing / Offline. Edits sync continuously; this tells people when that is not true. */
export function SaveIndicator({ session }: { session: CollabSession }) {
  const { status, synced } = useConnection(session);
  const [busy, setBusy] = useState(false);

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

  if (status === "disconnected") return <span className="sb-save sb-save--off" role="status"><CloudOff size={12} aria-hidden="true" /> Offline, edits are kept</span>;
  if (status === "connecting" || !synced || busy) return <span className="sb-save sb-save--busy" role="status"><RefreshCw size={12} className="spin" aria-hidden="true" /> Syncing</span>;
  return <span className="sb-save" role="status"><Check size={12} aria-hidden="true" /> All changes saved</span>;
}

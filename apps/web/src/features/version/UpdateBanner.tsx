import { RefreshCw } from "lucide-react";
import { dismissUnsyncedWarning, reloadApp, snoozeUpdate, useVersion } from "./store";
import "./version.css";

/** A floating, non-modal card: the app was redeployed. Never reloads by itself. */
export function UpdateBanner() {
  const visible = useVersion((s) => s.visible);
  const reload = useVersion((s) => s.reload);
  if (!visible) return null;
  return (
    <div className="update" role="status" aria-live="polite">
      <RefreshCw size={16} className={`update__icon${reload === "saving" ? " spin" : ""}`} aria-hidden="true" />
      <div className="update__text">
        {reload === "unsynced" ? (
          <>
            <div className="update__title">Your latest edits haven’t reached the server</div>
            <div className="update__detail">You’re offline, so reloading now could lose them. Wait for the connection to return, or reload anyway.</div>
          </>
        ) : (
          <>
            <div className="update__title">A new version of Typst Collab is available</div>
            <div className="update__detail">Reload to update.{reload === "saving" ? " Saving your edits first…" : ""}</div>
          </>
        )}
      </div>
      <div className="update__actions">
        {reload === "unsynced" ? (
          <>
            <button type="button" className="btn btn--sm btn--ghost" onClick={dismissUnsyncedWarning}>Wait</button>
            <button type="button" className="btn btn--sm" onClick={() => void reloadApp(true)}>Reload anyway</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--sm btn--ghost" onClick={snoozeUpdate} disabled={reload === "saving"}>Later</button>
            <button type="button" className="btn btn--sm btn--primary" onClick={() => void reloadApp()} disabled={reload === "saving"}>Reload</button>
          </>
        )}
      </div>
    </div>
  );
}

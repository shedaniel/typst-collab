import { AlertCircle, Check } from "lucide-react";
import { useUploads } from "./uploads";

/** Progress list shown at the foot of the sidebar while files upload. */
export function UploadTray() {
  const items = useUploads((s) => s.items);
  if (!items.length) return null;
  return (
    <div className="uptray" role="status" aria-live="polite">
      {items.map((i) => (
        <div key={i.id} className={`uptray__item${i.error ? " is-error" : ""}`}>
          <span className="uptray__icon">{i.error ? <AlertCircle size={13} /> : i.done ? <Check size={13} /> : <span className="spinner uptray__spin" />}</span>
          <span className="uptray__name" title={i.name}>{i.name}</span>
          {!i.done && <span className="uptray__pct tnum">{Math.round(i.progress * 100)}%</span>}
          {!i.done && <span className="uptray__bar"><span style={{ width: `${i.progress * 100}%` }} /></span>}
        </div>
      ))}
    </div>
  );
}

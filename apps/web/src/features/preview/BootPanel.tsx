import { AlertTriangle, Check, Circle, Copy, RefreshCw, X } from "lucide-react";
import { useBoot, collectDiagnostics, useBootClock } from "./bootStore";
import { healthMessage, percentOf, stepHealth, stepLabel, STEP_ORDER, type Health } from "./bootProgress";
import { toast } from "~/lib/toasts";

/** What the preview is waiting for, one line per step; failures say which step and why, with Retry and diagnostics. */
export function BootPanel({ onRetry }: { onRetry(): void }) {
  const state = useBoot((s) => s.state);
  const now = useBootClock(true);
  const rows = STEP_ORDER.map((id) => {
    const step = state.steps[id];
    return { step, health: stepHealth(step, now), pct: percentOf(step) };
  });
  const trouble = rows.some((r) => r.health === "failed" || r.health === "stalled");
  const copy = () => {
    const text = collectDiagnostics();
    void navigator.clipboard?.writeText(text).then(() => toast.success("Diagnostics copied"), () => toast.error("Couldn’t copy", "Select the text in the console instead (filter: preview boot)."));
    console.info(text);
  };
  return (
    <div className="pvboot" role="group" aria-label="Preview start-up">
      <ol className="pvboot__steps">
        {rows.map(({ step, health, pct }) => {
          const msg = healthMessage(step, now, health);
          const note = step.status === "done" ? step.note : null;
          return (
            <li key={step.id} className={`pvboot__step is-${step.status} is-${health}`}>
              <span className="pvboot__icon" aria-hidden="true">
                {step.status === "done" ? <Check size={13} /> : step.status === "failed" ? <X size={13} /> : step.status === "active" ? (health === "stalled" ? <AlertTriangle size={13} /> : <span className="spinner" />) : <Circle size={9} />}
              </span>
              <span className="pvboot__label">{stepLabel(step)}</span>
              {step.status === "active" && pct != null && <span className="pvboot__bar" aria-hidden="true"><span style={{ width: `${Math.round(pct * 100)}%` }} /></span>}
              {msg && <span className={`pvboot__msg pvboot__msg--${health as Health}`} role={health === "failed" || health === "stalled" ? "alert" : undefined}>{msg}</span>}
              {note && step.id !== "connect" && <span className="pvboot__note">{note}</span>}
            </li>
          );
        })}
      </ol>
      {state.offline && <p className="pvboot__offline">The project connection is not up. Compiling the document as loaded; changes from others will appear when it reconnects.</p>}
      {trouble && (
        <div className="pvboot__actions">
          <button type="button" className="btn btn--sm" onClick={onRetry}><RefreshCw size={13} /> Retry</button>
          <button type="button" className="btn btn--sm" onClick={copy}><Copy size={13} /> Copy diagnostics</button>
        </div>
      )}
    </div>
  );
}

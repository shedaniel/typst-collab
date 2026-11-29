import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useToasts } from "~/lib/toasts";

const ICONS = { info: Info, success: CheckCircle2, error: AlertCircle } as const;

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="toasts" role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div key={t.id} className={`toast toast--${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            <Icon size={16} className="toast__icon" />
            <div className="toast__text">
              <div className="toast__title">{t.title}</div>
              {t.detail && <div className="toast__detail">{t.detail}</div>}
            </div>
            {t.action && <button type="button" className="btn btn--sm" onClick={() => { t.action?.run(); dismiss(t.id); }}>{t.action.label}</button>}
            <button type="button" className="icon-btn icon-btn--sm" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={14} /></button>
          </div>
        );
      })}
    </div>
  );
}

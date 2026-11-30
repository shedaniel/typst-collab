import { meterFor } from "./usage";

/** "412 MB of 1 GB" with a bar: amber from 80 %, stronger at 90 %, red at 100 %, the red pulses once at 110 % (edits dropped). */
export function UsageMeter({ used, limit, label = "Storage used", compact, inline }: { used: number; limit: number | null | undefined; label?: string; compact?: boolean; inline?: boolean }) {
  const m = meterFor(used, limit);
  return (
    <div className={`meter meter--${m.tone}${compact ? " meter--compact" : ""}${inline ? " meter--inline" : ""}`}>
      <div className="meter__row">
        <span className="meter__text tnum">{m.text}</span>
        {!m.unlimited && <span className="meter__pct tnum">{m.percent} %</span>}
      </div>
      {!m.unlimited && (
        <div className="meter__bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(m.percent, 100)} aria-valuetext={`${m.text}, ${m.percent} percent`}>
          <i style={{ width: `${m.fraction * 100}%` }} />
        </div>
      )}
      {m.hint && <p className="meter__hint" role={m.tone === "full" || m.tone === "over" ? "alert" : undefined}>{m.hint}</p>}
    </div>
  );
}

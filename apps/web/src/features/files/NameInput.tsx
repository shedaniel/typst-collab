import { useEffect, useRef, useState } from "react";

interface Props {
  initial: string;
  /** Select only the stem (before the extension) on mount. */
  selectStem?: boolean;
  placeholder?: string;
  validate(name: string): string | null;
  onCommit(name: string): void;
  onCancel(): void;
}

export function NameInput({ initial, selectStem, placeholder, validate, onCommit, onCancel }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf(".");
    if (selectStem && dot > 0) el.setSelectionRange(0, dot); else el.select();
  }, [initial, selectStem]);

  const finish = (commit: boolean) => {
    if (done.current) return;
    if (!commit) { done.current = true; onCancel(); return; }
    const v = value.trim();
    if (!v || v === initial) { done.current = true; onCancel(); return; }
    const err = validate(v);
    if (err) { setError(err); return; }
    done.current = true;
    onCommit(v);
  };

  return (
    <span className="nameinput">
      <input
        ref={ref} value={value} placeholder={placeholder} spellCheck={false} aria-label="Name" aria-invalid={!!error}
        className="nameinput__field"
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        onBlur={() => finish(!error && value.trim() !== "")}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return; // Enter that confirms an IME candidate is not a commit
          if (e.key === "Enter") { e.preventDefault(); finish(true); }
          if (e.key === "Escape") { e.preventDefault(); finish(false); }
        }}
        onClick={(e) => e.stopPropagation()}
      />
      {error && <span className="nameinput__error" role="alert">{error}</span>}
    </span>
  );
}

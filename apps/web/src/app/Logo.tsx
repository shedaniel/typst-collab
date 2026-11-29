export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo-mark">
      <rect width="32" height="32" rx="8" className="logo-mark__bg" />
      <path d="M9 7h10l5 5v13a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" className="logo-mark__page" />
      <path d="M19 7v5h5" className="logo-mark__fold" />
      <path d="M12 15h8M16 15v8" className="logo-mark__t" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <LogoMark />
      <span className="wordmark__text">Typst <em>Collab</em></span>
    </span>
  );
}

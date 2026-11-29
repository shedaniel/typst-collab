import { LogoMark } from "./Logo";

export function BootScreen({ label = "Opening the workspace" }: { label?: string }) {
  return (
    <div className="boot" role="status" aria-live="polite">
      <div className="boot__mark"><LogoMark size={40} /></div>
      <p className="boot__label">{label}</p>
    </div>
  );
}

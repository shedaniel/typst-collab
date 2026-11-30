import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Popover, type Placement } from "./Popover";
import { formatShortcut } from "~/lib/platform";
import { useCan } from "~/features/auth/access";
import { gateMenu } from "~/features/auth/menuGate";

export type MenuItem =
  | { separator: true }
  | { heading: string }
  | {
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      hint?: string;
      /** Role gate (see `features/auth/menuGate`): hidden, or disabled with a hint when `visible`, for people without the right. */
      needs?: "edit" | "comment" | "manage";
      visible?: boolean;
      onSelect(): void;
    };

const isAction = (i: MenuItem): i is Extract<MenuItem, { id: string }> => "id" in i;

interface MenuListProps {
  items: MenuItem[];
  onClose(): void;
}

function MenuList({ items, onClose }: MenuListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = items.filter(isAction).filter((i) => !i.disabled);
  const [active, setActive] = useState(enabled[0]?.id ?? "");

  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);

  const move = (d: number) => {
    const idx = enabled.findIndex((i) => i.id === active);
    const next = enabled[(idx + d + enabled.length) % enabled.length];
    if (next) setActive(next.id);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Home") { e.preventDefault(); setActive(enabled[0]?.id ?? ""); }
    else if (e.key === "End") { e.preventDefault(); setActive(enabled[enabled.length - 1]?.id ?? ""); }
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const it = enabled.find((i) => i.id === active);
      if (it) { onClose(); it.onSelect(); }
    } else if (e.key === "Tab") onClose();
  };

  return (
    <div ref={ref} className="menu" role="menu" tabIndex={-1} onKeyDown={onKeyDown} aria-activedescendant={`mi-${active}`}>
      {items.map((it, i) => {
        if ("separator" in it) return <div key={`s${i}`} className="menu__sep" role="separator" />;
        if ("heading" in it) return <div key={`h${i}`} className="menu__heading">{it.heading}</div>;
        return (
          <div
            key={it.id}
            id={`mi-${it.id}`}
            role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
            aria-checked={it.checked}
            aria-disabled={it.disabled}
            className={`menu__item${it.id === active ? " is-active" : ""}${it.danger ? " is-danger" : ""}${it.disabled ? " is-disabled" : ""}`}
            onPointerMove={() => !it.disabled && setActive(it.id)}
            onClick={() => { if (it.disabled) return; onClose(); it.onSelect(); }}
          >
            <span className="menu__icon">{it.checked ? "✓" : it.icon}</span>
            <span className="menu__label">{it.label}{it.hint && <span className="menu__hint">{it.hint}</span>}</span>
            {it.shortcut && <kbd className="menu__kbd">{formatShortcut(it.shortcut)}</kbd>}
          </div>
        );
      })}
    </div>
  );
}

interface MenuProps {
  items: MenuItem[];
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  placement?: Placement;
  label?: string;
}

export function Menu({ items: all, anchor, open, onClose, placement = "bottom-start", label }: MenuProps) {
  const can = useCan();
  const items = gateMenu(all, can);
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} placement={placement} role="presentation" label={label} className="popover--menu">
      <MenuList items={items} onClose={onClose} />
    </Popover>
  );
}

/** Context menu at an arbitrary viewport point. */
export function ContextMenu({ items: all, point, onClose }: { items: MenuItem[]; point: { x: number; y: number } | null; onClose(): void }) {
  const can = useCan();
  const items = gateMenu(all, can);
  return (
    <Popover open={!!point} point={point ?? undefined} onClose={onClose} role="presentation" className="popover--menu">
      <MenuList items={items} onClose={onClose} />
    </Popover>
  );
}

/** Convenience: state for a button-anchored menu. */
export function useMenu() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return { ref, open, close, toggle: () => setOpen((o) => !o) };
}

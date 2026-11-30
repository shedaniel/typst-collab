import { useSyncExternalStore } from "react";

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => matchMedia(query).matches,
  );
}

/** Phones: narrow screens, and landscape phones (short and touch-driven). Tablets and desktops keep the desktop layout. */
export const PHONE_QUERY = "(max-width: 640px), (max-height: 500px) and (pointer: coarse)";
export const usePhone = () => useMedia(PHONE_QUERY);

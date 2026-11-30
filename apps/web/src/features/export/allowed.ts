import { useAuth } from "~/lib/auth";

/** Guests may export unless the administrator switched it off (`guestExport` in `/api/auth/config`); everyone else always may. */
export const exportAllowedNow = () => { const a = useAuth.getState(); return !a.guest || a.config?.guestExport !== false; };
export const useExportAllowed = () => useAuth((a) => !a.guest || a.config?.guestExport !== false);

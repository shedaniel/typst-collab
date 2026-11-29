import { formatShortcut } from "~/lib/platform";

export const Kbd = ({ keys }: { keys: string }) => <kbd className="kbd">{formatShortcut(keys)}</kbd>;

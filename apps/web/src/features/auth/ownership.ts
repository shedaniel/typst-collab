import type { ClientIdentity } from "@typst-collab/shared";
import { isAccounts, useAuth } from "~/lib/auth";
import { authorId, guestSessionId, isGuestIdentity } from "~/lib/identity";

type Who = Pick<ClientIdentity, "name"> & Partial<Pick<ClientIdentity, "authorId" | "userId" | "sessionId" | "guest">>;

/**
 * "Is this mine?" for a message or thread author. Accounts mode never compares names: an account matches by its author id (`u:<id>`,
 * or the legacy `userId`), a guest by its session id (a second guest with the same name owns nothing of yours, and renaming does not
 * orphan your comments). `none` mode keeps the old name comparison.
 */
export function isMine(author: Who | null | undefined, myName: string): boolean {
  if (!author) return false;
  if (!isAccounts()) return author.name === myName;
  if (isGuestIdentity()) { const sid = guestSessionId(); return !!sid && author.sessionId === sid; }
  const uid = useAuth.getState().me?.user.id;
  return author.authorId === authorId() || (!!uid && author.userId === uid);
}

/** Fields that make a comment written straight into the Y.Doc editable by its author over REST (the server stamps REST writes itself). */
export function authorStamp(): Partial<ClientIdentity> {
  if (!isAccounts()) return {};
  const sid = guestSessionId();
  return sid ? { authorId: authorId(), guest: true, sessionId: sid } : { authorId: authorId() };
}

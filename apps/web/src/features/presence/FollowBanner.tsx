import { useWorkspace } from "~/features/workspace/store";

export function FollowBanner({ people }: { people: { clientId: number; user: { name: string; color: string } }[] }) {
  const following = useWorkspace((s) => s.following);
  const stop = useWorkspace((s) => s.follow);
  const who = people.find((p) => p.clientId === following);
  if (following == null || !who) return null;
  return (
    <div className="follow" role="status" style={{ ["--follow-color" as string]: who.user.color }}>
      <span className="follow__dot" aria-hidden="true" />
      <span>Following <strong>{who.user.name}</strong></span>
      <button type="button" className="btn btn--sm btn--ghost" onClick={() => stop(null)}>Stop</button>
    </div>
  );
}

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientIdentity } from "@typst-collab/shared";
import { EditError } from "../src/core/errors";
import { AGENT_SESSION_IDLE_MS } from "../src/core/store";
import { makeCore, type TestCore } from "./helpers";

let core: TestCore;
let id: string;
const human: ClientIdentity = { name: "Alice", icon: "fox", color: "#112233", kind: "human" };
const agent: ClientIdentity = { name: "Claude (agent)", icon: "robot", color: "#445566", kind: "agent" };
const other: ClientIdentity = { name: "Cursor (agent)", icon: "robot", color: "#665544", kind: "agent" };
const store = () => core.store;
const agentVersions = async () => (await store().listVersions(id)).filter((v) => v.kind === "agent");
/** Pretend the agent's last write happened `ms` ago (in memory and in the activity log). */
function age(who: ClientIdentity, ms: number) {
  (store() as unknown as { agentLast: Map<string, number> }).agentLast.set(`${id}\0${who.name}`, Date.now() - ms);
  core.db.query("UPDATE activity SET at = at - ? WHERE project_id = ?").run(ms, id);
  (store().activity as unknown as { bursts: Map<string, unknown> }).bursts.clear();
}

beforeEach(async () => {
  core = await makeCore();
  id = (await store().createProject({ name: "A", templateId: "blank", creator: human })).id;
  await store().writeText(id, "main.typ", "human text", human);
});
afterEach(() => core.cleanup());

describe("agent sessions", () => {
  test("first agent write snapshots the state BEFORE the write, then later writes reuse the session", async () => {
    await store().writeText(id, "main.typ", "agent text", agent);
    await store().editText(id, "main.typ", [{ oldText: "agent", newText: "agent 2" }], agent);
    await store().writeText(id, "extra.typ", "more", agent);
    const versions = await agentVersions();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ label: "Before Claude (agent)", author: { name: "Claude (agent)", kind: "agent" } });
    const v = (await store().getVersion(id, versions[0]!.id))!;
    expect(v.files["main.typ"]).toBe("human text");
    expect(v.files["extra.typ"]).toBeUndefined();

    const events = await store().listActivity(id);
    const session = events.filter((e) => e.kind === "agent-session");
    expect(session).toHaveLength(1);
    expect(session[0]).toMatchObject({ versionId: versions[0]!.id, actor: { name: "Claude (agent)" } });
    // the session event precedes the agent's edits in the feed
    const order = events.reverse().map((e) => e.kind);
    expect(order.indexOf("agent-session")).toBeLessThan(order.lastIndexOf("edit"));
  });

  test("concurrent writes from one agent create exactly one baseline", async () => {
    await Promise.all([
      ...Array.from({ length: 8 }, (_, i) => store().writeText(id, `f${i}.typ`, `x${i}`, agent)),
      store().putAsset(id, "img/a.png", new Uint8Array([1]), "image/png", agent),
      store().putAsset(id, "img/b.png", new Uint8Array([2]), "image/png", agent),
      store().editText(id, "main.typ", [{ oldText: "human", newText: "robot" }], agent),
    ]);
    const versions = await agentVersions();
    expect(versions).toHaveLength(1);
    const v = (await store().getVersion(id, versions[0]!.id))!;
    expect(Object.keys(v.files)).toEqual(["main.typ"]);
    expect(v.files["main.typ"]).toBe("human text");
    expect(Object.keys(v.assets)).toEqual([]);
    expect((await store().listActivity(id)).filter((e) => e.kind === "agent-session")).toHaveLength(1);
  });

  test("putAsset baseline is taken before the asset appears", async () => {
    await store().putAsset(id, "logo.png", new Uint8Array([9, 9]), "image/png", agent);
    const v = (await store().getVersion(id, (await agentVersions())[0]!.id))!;
    expect(v.assets["logo.png"]).toBeUndefined();
  });

  test("a failed write leaves no baseline behind", async () => {
    await expect(store().editText(id, "main.typ", [{ oldText: "nope", newText: "x" }], agent)).rejects.toBeInstanceOf(EditError);
    expect(await agentVersions()).toHaveLength(0);
    expect((await store().listActivity(id)).some((e) => e.kind === "agent-session")).toBe(false);
    await store().writeText(id, "main.typ", "ok", agent);
    expect(await agentVersions()).toHaveLength(1);
  });

  test("new session after 10 minutes idle; separate sessions per agent; humans never start one", async () => {
    await store().writeText(id, "main.typ", "1", agent);
    age(agent, AGENT_SESSION_IDLE_MS - 60_000);
    await store().writeText(id, "main.typ", "2", agent);
    expect(await agentVersions()).toHaveLength(1);
    age(agent, AGENT_SESSION_IDLE_MS + 1000);
    await store().writeText(id, "main.typ", "3", agent);
    const versions = await agentVersions();
    expect(versions).toHaveLength(2);
    expect((await store().getVersion(id, versions[0]!.id))!.files["main.typ"]).toBe("2");

    await store().writeText(id, "main.typ", "4", other);
    expect((await agentVersions()).map((v) => v.label)).toContain("Before Cursor (agent)");
    await store().writeText(id, "main.typ", "5", human);
    expect(await agentVersions()).toHaveLength(3);
  });

  test("session state survives losing the in-memory map (uses the activity log)", async () => {
    await store().writeText(id, "main.typ", "1", agent);
    (store() as unknown as { agentLast: Map<string, number> }).agentLast.clear();
    await store().writeText(id, "main.typ", "2", agent);
    expect(await agentVersions()).toHaveLength(1);
  });

  test("move, remove, restore and accepting suggestions also start a session", async () => {
    for (const [i, op] of ([
      () => store().move(id, "main.typ", "moved.typ", agent),
      () => store().remove(id, "moved.typ", agent),
      async () => { const v = await store().createVersion(id, { label: "x" }); await store().restoreVersion(id, v.id, agent); },
      async () => {
        await store().writeText(id, "s.typ", "abc", human);
        const t = await store().createThread(id, { kind: "suggestion", file: "s.typ", from: 0, to: 1, replacement: "Z" }, human);
        await store().acceptSuggestion(id, t.id, agent);
      },
    ] as (() => Promise<unknown>)[]).entries()) {
      (store() as unknown as { agentLast: Map<string, number> }).agentLast.clear();
      core.db.query("DELETE FROM activity WHERE project_id = ?").run(id);
      await op();
      expect((await agentVersions()).length).toBe(i + 1);
    }
    expect(await store().readText(id, "s.typ")).toBe("Zbc");
  });

  test("thinning keeps agent baselines younger than 7 days", () => {
    const repo = store().versions;
    const snap = { files: { "main.typ": "x" }, assets: {}, mainFile: "main.typ" };
    // a fixed clock in the middle of an hour and of a (UTC) day: thinning buckets by hour / day, so "one minute later" and "one hour later" must not
    // be able to straddle a bucket boundary depending on when the test happens to run
    const now = Date.UTC(2026, 5, 15, 12, 30, 0);
    const day = 24 * 3_600_000;
    const young = [1, 2, 3].map((d) => repo.insert(id, { kind: "agent", label: "Before A", snapshot: snap }, now - d * day));
    const sameHourAutos = [0, 1].map((m) => repo.insert(id, { kind: "auto", snapshot: snap }, now - 2 * day + m * 60_000));
    const oldAgents = [0, 1].map((h) => repo.insert(id, { kind: "agent", label: "Before B", snapshot: snap }, now - 20 * day + h * 3_600_000));
    repo.thin(id, now);
    const left = new Set(repo.list(id).map((v) => v.id));
    for (const v of young) expect(left.has(v.id)).toBe(true);
    expect(sameHourAutos.filter((v) => left.has(v.id))).toHaveLength(1);
    expect(oldAgents.filter((v) => left.has(v.id))).toHaveLength(1); // old baselines thinned to one per day
  });

  test("REST version listing can filter by kind", async () => {
    await store().writeText(id, "main.typ", "agent text", agent);
    const r = await core.app.request(`/api/projects/${id}/versions?kind=agent`);
    const list = (await r.json()) as { kind: string }[];
    expect(list.length).toBe(1);
    expect(list[0]!.kind).toBe("agent");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { createDbBefore, type MigrationDb } from "../testing/index.js";

const MIGRATION = "20261225010000_machines";
const TABLES = [
  "Repo", "Feature", "Agent", "Decision", "RepoNotes", "Document", "Session", "SessionEvent",
  "VerificationRun", "SkillSource", "Skill", "SkillFile", "Secret",
] as const;
type Row = Record<string, unknown>;
type Snapshot = Record<(typeof TABLES)[number], Row[]>;

let db: MigrationDb;
afterEach(async () => {
  await db.dispose();
});

async function insert(table: string, row: Row): Promise<void> {
  const cols = Object.keys(row);
  await db.client.query(
    `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

async function rowsOf(table: string): Promise<Row[]> {
  const { rows } = await db.client.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM "${table}" t ORDER BY to_jsonb(t)::text COLLATE "C"`);
  return rows.map((x) => x.r);
}

async function snapshot(): Promise<Snapshot> {
  const out = {} as Snapshot;
  for (const t of TABLES) out[t] = await rowsOf(t);
  return out;
}

const AT = "2026-12-01T10:00:00.000Z";
const byId = (rows: Row[]) => new Map(rows.map((r) => [r.id as string, r]));

const repo = (id: string, projectKey: string, localPath: string | null, extra: Row = {}) =>
  insert("Repo", { id, projectKey, rootCommit: `root-${id}`, name: id, localPath, updatedAt: AT, ...extra });
const feature = (id: string, state: string, extra: Row = {}) =>
  insert("Feature", { id, repoId: "hosted", key: id, behavior: "b", verification: "v", state, updatedAt: AT, ...extra });
const session = (id: string, status: string, worktreePath: string, repoId = "hosted") =>
  insert("Session", { id, repoId, worktreePath, status, branch: "b", startCommit: "c", pid: 1 });
const run = (id: string, status: string, extra: Row = {}) =>
  insert("VerificationRun", {
    id, repoId: "hosted", kind: "feature", status, command: "c", cwd: "d:/w/a", branch: "b", commitSha: "s", dirty: false, ...extra,
  });

/** One row or more of every table, and every state a claim, session or run can be in. */
async function seed(): Promise<void> {
  await repo("hosted", "gitlab.example.invalid/team/x", "d:/r/x", { remoteUrl: "https://gitlab.example.invalid/team/x.git" });
  await repo("local-only", "path:d:/r/Dự án mới", "d:/r/Dự án mới");
  await repo("same-folder", "gitlab.example.invalid/team/y", "d:/r/x");
  await repo("odd", "path:c:/path:local:/z", "c:/path:local:/z");

  await run("r-passed", "passed", { sessionId: "s-open" });
  await run("r-queued", "queued");
  await run("r-running", "running", { cwd: "d:/w/b" });
  for (const s of ["failed", "timed_out", "error"]) await run(`r-${s}`, s, { sessionId: "gone" });

  const claim = (wt: string) => ({ claimWorktree: wt, claimBranch: "b", claimedAt: AT });
  await feature("f-new", "not_started");
  await feature("f-active", "active", { ...claim("d:/w/a"), pauseNote: "half done" });
  await feature("f-active-unclaimed", "active");
  await feature("f-blocked", "blocked", { ...claim("d:/w/b"), blockedReason: "waits" });
  await feature("f-blocked-unclaimed", "blocked", { blockedReason: "waits" });
  await feature("f-passing", "passing", { ...claim("d:/w/a"), passedRunId: "r-passed" });
  await feature("f-passing-unclaimed", "passing");
  await feature("f-merged", "merged", { mergedAt: AT });
  await feature("f-merged-claimed", "merged", { ...claim("d:/w/a"), mergedAt: AT });

  await session("s-open", "open", "d:/w/a");
  await session("s-open-2", "open", "d:/w/Dự án", "local-only");
  for (const s of ["clean", "unclean", "abandoned"]) await session(`s-${s}`, s, "d:/w/a");
  await insert("SessionEvent", { id: "e", sessionId: "s-open", kind: "tool_call", name: "n", ok: true });

  await insert("Agent", { id: "a", repoId: "hosted", key: "k", role: "r", instructions: "i" });
  await insert("Decision", { id: "d", repoId: "hosted", key: "k", date: "2026-12-01", title: "t", rationale: "r" });
  await insert("RepoNotes", { repoId: "hosted", updatedAt: AT });
  await insert("Document", { id: "doc", repoId: "hosted", kind: "spec", slug: "s", title: "t", body: "b", updatedAt: AT });
  await insert("Skill", {
    id: "sk", sourceId: "skillsrc_anthropic", key: "anthropic:x", dir: "x", name: "x", description: "d", body: "b",
    commitSha: "c", treeSha: "t", updatedAt: AT,
  });
  await insert("SkillFile", { id: "sf", skillId: "sk", path: "SKILL.md", content: Buffer.from("x"), size: 1, isText: true });
  await insert("Secret", { name: "TOKEN", keyId: "k", iv: "i", tag: "t", ciphertext: "c", updatedAt: AT });
}

describe("machines migration", () => {
  it("keeps every row and gives what exists to the machine 'local'", async () => {
    db = await createDbBefore(MIGRATION);
    await seed();
    const before = await snapshot();
    for (const t of TABLES) expect(before[t].length, t).toBeGreaterThan(0);

    await db.migrate();
    const after = await snapshot();

    expect(await rowsOf("Machine")).toEqual([
      { id: "local", name: "This machine", keyHash: null, createdAt: expect.any(String), keyIssuedAt: null, lastSeenAt: null, revokedAt: null },
    ]);
    for (const t of TABLES) {
      if (["Repo", "Feature", "Session", "VerificationRun"].includes(t)) continue;
      expect(after[t], t).toEqual(before[t]);
    }
    for (const t of ["Session", "VerificationRun"] as const) {
      expect(byId(after[t]), t).toEqual(byId(before[t].map((r) => ({ ...r, machineId: "local" }))));
    }
    expect(byId(after.Feature)).toEqual(
      byId(before.Feature.map((f) => ({ ...f, claimMachineId: f.claimWorktree === null ? null : "local" }))),
    );
    const keys: Record<string, string> = { "local-only": "path:local:d:/r/Dự án mới", odd: "path:local:c:/path:local:/z" };
    expect(byId(after.Repo)).toEqual(
      byId(before.Repo.map(({ localPath: _, ...r }) => ({ ...r, projectKey: keys[r.id as string] ?? r.projectKey }))),
    );
    const checkouts = (await rowsOf("RepoCheckout")).map((c) => [c.repoId, c.machineId, c.localPath]);
    expect(checkouts.sort()).toEqual(before.Repo.map((r) => [r.id, "local", r.localPath]).sort());
  });

  it("allows one open session and one held claim per machine and worktree", async () => {
    db = await createDbBefore(MIGRATION);
    await seed();
    await db.migrate();
    await insert("Machine", { id: "b", name: "other" });
    const open = (id: string, machineId: string) =>
      insert("Session", { id, repoId: "hosted", worktreePath: "d:/w/a", status: "open", branch: "b", startCommit: "c", pid: 1, machineId });
    const held = (id: string, claimMachineId: string, state = "active") => feature(id, state, { claimWorktree: "d:/w/a", claimMachineId });

    await expect(open("n1", "local")).rejects.toThrow("Session_open_worktree_key");
    await open("n2", "b");
    await expect(open("n3", "b")).rejects.toThrow("Session_open_worktree_key");
    await expect(held("n4", "local", "blocked")).rejects.toThrow("Feature_claim_wip_key");
    await held("n5", "b");
    await expect(held("n6", "b")).rejects.toThrow("Feature_claim_wip_key");
    await held("n7", "b", "passing");

    // A machine with history cannot be deleted, and nothing points to one that does not exist.
    await expect(db.client.query(`DELETE FROM "Machine" WHERE "id" = 'local'`)).rejects.toThrow("foreign key");
    await expect(open("n8", "nobody")).rejects.toThrow("Session_machineId_fkey");
    await expect(session("n9", "clean", "d:/w/a")).rejects.toThrow("machineId");
  });

  it("works on an empty database, and on a repo without a local path", async () => {
    db = await createDbBefore(MIGRATION);
    await db.client.query(`ALTER TABLE "Repo" ALTER COLUMN "localPath" DROP NOT NULL`);
    await repo("no-path", "gitlab.example.invalid/team/z", null);
    await db.migrate();
    expect((await rowsOf("Repo")).map((r) => r.id)).toEqual(["no-path"]);
    expect(await rowsOf("RepoCheckout")).toEqual([]);
    expect(await rowsOf("Session")).toEqual([]);
  });

  it("changes nothing when it fails half way", async () => {
    db = await createDbBefore(MIGRATION);
    await seed();
    const before = await snapshot();
    // Collides with an index the migration creates near its end.
    await db.client.query(`CREATE TABLE "RepoCheckout_machineId_localPath_idx" ("x" INT)`);
    await expect(db.migrate()).rejects.toThrow("already exists");
    expect(await snapshot()).toEqual(before);
    const { rows } = await db.client.query(`SELECT to_regclass('"Machine"') AS t`);
    expect(rows).toEqual([{ t: null }]);
  });
});

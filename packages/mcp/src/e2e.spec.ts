import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { ALL_TOOLS } from "./tools/index.js";
import { invokeTool } from "./tools/run-tool.js";
import type { ToolContext } from "./tools/types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
let f: GitFixture;

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  ctx = { harness, machine: harness.localMachine, resolveRepoRoot: async (a) => a!, reportProgress: async () => {} };
});

afterAll(async () => {
  await harness.shutdown();
  await f?.dispose();
  await db.dispose();
});

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
type Res = { content: Array<{ text: string }>; isError?: boolean };
const json = (r: Res) => JSON.parse(r.content[0]!.text);
const ok = (r: Res) => {
  expect(r.isError, r.content[0]?.text).toBeUndefined();
  expect(r.content[0]!.text).not.toMatch(/"(machine|ops)":/); // internal to the server
  return json(r);
};
const FILE_VERIFY = (file: string) => `node -e "require('fs').accessSync('${file}')"`;
const keysOf = (xs: Array<{ key: string }>) => xs.map((x) => x.key);

describe("end-to-end flow (spec §18)", () => {
  it("init → readiness → parallel claims → verify → handoff repair → merge", async () => {
    f = await createGitRepo();
    await f.commit({ "AGENTS.md": "# agent notes\n", "check.js": "process.exit(0);\n" }, "add agent notes and check");

    // init + first context
    ok(await call("harness_init", { repoRoot: f.dir, name: "e2e", checkCommands: [{ name: "check", command: "node check.js" }] }));
    const main = ok(await call("harness_get_context", { repoRoot: f.dir }));
    expect(main.managed).toBe(true);

    // readiness fails on the tracked AGENTS.md (other checks, e.g. features, may fail too)
    const notReady = ok(await call("harness_check_readiness", { repoRoot: f.dir }));
    expect(notReady.ready).toBe(false);
    expect(notReady.issues.map((i: { check: string }) => i.check)).toContain("trace_files");

    // remove the trace file, add 3 features, readiness passes
    await f.git(["rm", "AGENTS.md"]);
    await f.git(["commit", "-m", "remove agent notes"]);
    const verifications = ["f01.txt", "f02.txt", "f03.txt"];
    for (const [i, file] of verifications.entries()) {
      ok(
        await call("harness_upsert_feature", {
          repoRoot: f.dir,
          key: `F0${i + 1}`,
          behavior: `behavior ${i + 1}`,
          verification: FILE_VERIFY(file),
          ...(i === 2 ? { dependsOn: ["F01"] } : {}),
        }),
      );
    }
    const ready = ok(await call("harness_check_readiness", { repoRoot: f.dir }));
    expect(ready.issues).toEqual([]);
    expect(ready.ready).toBe(true);

    // two parallel worktrees claim without a key
    const wtA = await f.worktree("feat/a");
    const wtB = await f.worktree("feat/b");
    ok(await call("harness_get_context", { repoRoot: wtA }));
    const ctxB = ok(await call("harness_get_context", { repoRoot: wtB }));
    expect(ctxB.nextReady.map((x: { key: string }) => x.key)).toEqual(["F01", "F02"]);
    const claimA = ok(await call("harness_claim_task", { repoRoot: wtA }));
    const claimB = ok(await call("harness_claim_task", { repoRoot: wtB }));
    expect([claimA.key, claimB.key]).toEqual(["F01", "F02"]);
    expect(keysOf(ok(await call("harness_list_features", { repoRoot: wtA, ready: true })))).not.toContain("F03");
    // a fresh worktree that holds nothing: F03 is refused because of its dependency, not because of WIP
    const wtD = await f.worktree("feat/d");
    ok(await call("harness_get_context", { repoRoot: wtD }));
    const blocked = await call("harness_claim_task", { repoRoot: wtD, key: "F03" });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]!.text).toContain("F03 depends on F01, which is not merged yet.");

    // worktree A: verify fails, commit, verify passes with a diffStat
    const failed = ok(await call("harness_verify_feature", { repoRoot: wtA, key: "F01", waitSec: 60 }));
    expect(failed.run.status).toBe("failed");
    writeFileSync(`${wtA}/f01.txt`, "x");
    await f.git(["add", "f01.txt"], wtA);
    await f.git(["commit", "-m", "add f01"], wtA);
    const passed = ok(await call("harness_verify_feature", { repoRoot: wtA, key: "F01", waitSec: 60 }));
    expect(passed.run.status).toBe("passed");
    expect(passed.feature.state).toBe("passing");
    const afterPass = ok(await call("harness_get_context", { repoRoot: wtA }));
    expect(afterPass.readyToMerge).toHaveLength(1);
    expect(afterPass.readyToMerge[0].key).toBe("F01");
    expect(afterPass.readyToMerge[0].diffStat).toBeTruthy();
    const startCommit = afterPass.session.startCommit as string;

    // dirty handoff: stray file + committed debug line + trace trailer in the commit message
    writeFileSync(`${wtA}/x.js`, "console.log(1);\n");
    await f.git(["add", "x.js"], wtA);
    await f.git(["commit", "-m", "add x\n\nCo-authored-by: Claude <noreply@anthropic.com>"], wtA);
    writeFileSync(`${wtA}/stray.txt`, "stray");
    const dirty = ok(await call("harness_handoff", { repoRoot: wtA, summary: "first try" }));
    expect(dirty.clean).toBe(false);
    const checks = dirty.issues.map((i: { check: string }) => i.check);
    expect(checks).toEqual(expect.arrayContaining(["clean_tree", "debug", "trace_commits"]));

    // repair: squash since the session start, drop the debug line and stray file, one clean commit
    await f.git(["reset", "--soft", startCommit], wtA);
    writeFileSync(`${wtA}/x.js`, "module.exports = 1;\n");
    rmSync(`${wtA}/stray.txt`);
    expect(existsSync(`${wtA}/stray.txt`)).toBe(false);
    await f.git(["add", "-A"], wtA);
    await f.git(["commit", "-m", "add f01 and x"], wtA);
    expect(readFileSync(`${wtA}/x.js`, "utf8")).not.toContain("console.log");

    // the pass is now stale; verify again, then the handoff is clean
    const stale = keysOf(
      (ok(await call("harness_list_features", { repoRoot: wtA })) as Array<{ key: string; stale: boolean }>).filter((x) => x.stale),
    );
    expect(stale).toEqual(["F01"]);
    const again = ok(await call("harness_verify_feature", { repoRoot: wtA, key: "F01", waitSec: 60 }));
    expect(again.run.status).toBe("passed");
    const clean = ok(await call("harness_handoff", { repoRoot: wtA, summary: "done" }));
    expect(clean.issues).toEqual([]);
    expect(clean.clean).toBe(true);

    // merge on main: F01 merged, F03 now ready
    await f.git(["merge", "--no-ff", "feat/a", "-m", "merge feat/a"]);
    const merged = ok(await call("harness_get_context", { repoRoot: f.dir }));
    const feats = ok(await call("harness_list_features", { repoRoot: f.dir })) as Array<{ key: string; state: string }>;
    expect(feats.find((x) => x.key === "F01")!.state).toBe("merged");
    expect(merged.nextReady.map((x: { key: string }) => x.key)).toContain("F03");

    // a write tool in a fresh worktree before get_context
    const wtC = await f.worktree("feat/c");
    const noSession = await call("harness_claim_task", { repoRoot: wtC });
    expect(noSession.isError).toBe(true);
    expect(noSession.content[0]!.text).toContain("harness_get_context");
    expect(noSession.content[0]!.text).toContain("No open session");
  }, 180_000);
});

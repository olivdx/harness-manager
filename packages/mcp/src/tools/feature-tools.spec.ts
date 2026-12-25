import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext } from "./types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
const fixtures: GitFixture[] = [];

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  ctx = { harness, machine: harness.localMachine, resolveRepoRoot: async (a) => a!, reportProgress: async () => {} };
});

afterAll(async () => {
  await harness.shutdown();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;

const SLOW_VERIFY = `node -e "setTimeout(()=>require('fs').accessSync('f01.txt'),3000)"`;
const FILE_VERIFY = (f: string) => `node -e "require('fs').accessSync('${f}')"`;

async function ready(checkCommands: unknown[] = [{ name: "ok", command: 'node -e "process.exit(0)"' }]) {
  const f = await createGitRepo();
  fixtures.push(f);
  const init = await call("harness_init", { repoRoot: f.dir, name: "app", checkCommands });
  expect(init.isError).toBeUndefined();
  await call("harness_get_context", { repoRoot: f.dir });
  const verifications = [SLOW_VERIFY, FILE_VERIFY("f02.txt"), FILE_VERIFY("f03.txt")];
  for (const [i, verification] of verifications.entries()) {
    const r = await call("harness_upsert_feature", {
      repoRoot: f.dir,
      key: `F0${i + 1}`,
      behavior: `behavior ${i + 1}`,
      verification,
    });
    expect(r.isError).toBeUndefined();
  }
  await db.prisma.repo.update({ where: { id: json(init).id }, data: { status: "ready" } });
  const wt = await f.worktree("feat/f01");
  await call("harness_get_context", { repoRoot: wt });
  return { f, wt };
}

describe("feature tools", () => {
  it("gives the description to the claimer and only flags it in the list", async () => {
    const { f, wt } = await ready();
    const description = "**Files:** `f01.txt`\n\n- [ ] Step 1: create it";
    const up = await call("harness_upsert_feature", {
      repoRoot: f.dir,
      key: "F01",
      behavior: "behavior 1",
      description,
      verification: SLOW_VERIFY,
    });
    expect(json(up).description).toBe(description);
    const listed = json(await call("harness_list_features", { repoRoot: f.dir }));
    expect(listed.map((x: { hasDescription: boolean }) => x.hasDescription)).toEqual([true, false, false]);
    expect("description" in listed[0]).toBe(false);
    expect(json(await call("harness_claim_task", { repoRoot: wt, key: "F01" })).description).toBe(description);
    expect(json(await call("harness_get_context", { repoRoot: wt })).claim.description).toBe(description);
  });

  it("lists features without a session and filters by state", async () => {
    const { f } = await ready();
    const all = json(await call("harness_list_features", { repoRoot: f.dir }));
    expect(all.map((x: { key: string }) => x.key)).toEqual(["F01", "F02", "F03"]);
    const none = json(await call("harness_list_features", { repoRoot: f.dir, state: "active" }));
    expect(none).toEqual([]);
  });

  it("claim makes F01 active; verify waitSec 1 returns the still-running hint, get_run later passes it", async () => {
    const { f, wt } = await ready();
    const claim = await call("harness_claim_task", { repoRoot: wt, key: "F01" });
    expect(claim.isError).toBeUndefined();
    expect(json(claim).state).toBe("active");

    writeFileSync(`${wt}/f01.txt`, "x");
    await f.git(["add", "f01.txt"], wt);
    await f.git(["commit", "-m", "work"], wt);

    const v = await call("harness_verify_feature", { repoRoot: wt, key: "F01", waitSec: 1 });
    expect(v.isError).toBeUndefined();
    const data = json(v);
    expect(["running", "queued"]).toContain(data.run.status);
    expect(data.hint).toBe("Still running. Call harness_get_run with this runId later.");

    let run = data.run;
    const stop = Date.now() + 20_000;
    while (!["passed", "failed", "timed_out", "error"].includes(run.status) && Date.now() < stop) {
      await new Promise((r) => setTimeout(r, 250));
      run = json(await call("harness_get_run", { repoRoot: wt, runId: data.run.id })).run;
    }
    expect(run.status).toBe("passed");
    const listed = json(await call("harness_list_features", { repoRoot: wt }));
    expect(listed.find((x: { key: string }) => x.key === "F01").state).toBe("passing");
    const got = json(await call("harness_get_run", { repoRoot: wt, runId: data.run.id }));
    expect(got.feature).toMatchObject({ key: "F01", state: "passing" });
  }, 40_000);

  it("verify with an uncommitted file passes dirty and returns the dirty hint", async () => {
    const { wt } = await ready();
    await call("harness_claim_task", { repoRoot: wt, key: "F02" });
    writeFileSync(`${wt}/f02.txt`, "x");
    const v = json(await call("harness_verify_feature", { repoRoot: wt, key: "F02", waitSec: 60 }));
    expect(v.run.status).toBe("passed");
    expect(v.run.dirty).toBe(true);
    expect(v.feature.state).toBe("active");
    expect(v.hint).toBe(
      "Verification passed on a dirty working tree. Commit your changes, then call harness_verify_feature again.",
    );
  }, 60_000);

  it("a dirty re-verify of an already passing feature still returns the dirty hint (M2)", async () => {
    const { f, wt } = await ready();
    await call("harness_claim_task", { repoRoot: wt, key: "F02" });
    writeFileSync(`${wt}/f02.txt`, "x");
    await f.git(["add", "f02.txt"], wt);
    await f.git(["commit", "-m", "f02"], wt);
    const first = json(await call("harness_verify_feature", { repoRoot: wt, key: "F02", waitSec: 60 }));
    expect(first.feature.state).toBe("passing");
    writeFileSync(`${wt}/stray.txt`, "x");
    const again = json(await call("harness_verify_feature", { repoRoot: wt, key: "F02", waitSec: 60 }));
    expect(again.run.dirty).toBe(true);
    expect(again.feature.state).toBe("passing");
    expect(again.hint).toContain("dirty working tree");
  }, 60_000);

  it("a failing verification returns the failure hint", async () => {
    const { wt } = await ready();
    await call("harness_claim_task", { repoRoot: wt, key: "F02" });
    const v = json(await call("harness_verify_feature", { repoRoot: wt, key: "F02", waitSec: 60 }));
    expect(v.run.status).toBe("failed");
    expect(v.hint).toBe("See run.tail for the failure; fix it and verify again.");
  }, 60_000);

  it("run_checks runs each configured check and returns the runs", async () => {
    const { wt } = await ready();
    const r = json(await call("harness_run_checks", { repoRoot: wt, waitSec: 60 }));
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0].kind).toBe("check");
    expect(r.runs[0].status).toBe("passed");
    expect(r.hint).toBeUndefined();
  }, 60_000);

  it("run_checks with no check commands is INVALID_STATE naming harness_update_config", async () => {
    const { wt } = await ready([]);
    const r = await call("harness_run_checks", { repoRoot: wt });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("no check commands");
    expect(text(r)).toContain("harness_update_config");
  });

  it("claim from the main checkout is ON_MAIN_BRANCH", async () => {
    const { f } = await ready();
    const r = await call("harness_claim_task", { repoRoot: f.dir });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("on the main branch");
  });

  it("release without a reason is a VALIDATION error", async () => {
    const { wt } = await ready();
    const r = await call("harness_release_task", { repoRoot: wt, key: "F01", to: "not_started" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Invalid input for harness_release_task");
    expect(text(r)).toContain("reason");
  });

  it("release returns an active task to not_started", async () => {
    const { wt } = await ready();
    await call("harness_claim_task", { repoRoot: wt, key: "F01" });
    const r = await call("harness_release_task", { repoRoot: wt, key: "F01", to: "not_started", reason: "swap" });
    expect(r.isError).toBeUndefined();
    expect(json(r).state).toBe("not_started");
  });

  it("upsert with state blocked and no blockedReason fails the refined schema", async () => {
    const { f } = await ready();
    const r = await call("harness_upsert_feature", {
      repoRoot: f.dir,
      key: "F09",
      behavior: "b",
      verification: FILE_VERIFY("x"),
      state: "blocked",
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("blockedReason");
  });
});

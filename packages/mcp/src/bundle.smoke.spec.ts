import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { HARNESS_TOOL_NAMES, normalizePath } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The smoke test builds its own copy next to dist (same depth, so installDir and node_modules resolve the
// same way) and never touches dist, the bundle the user's clients run.
const SMOKE_DIR = ".smoke-dist";
const BUNDLE = path.join(PKG_DIR, SMOKE_DIR, "harness-mcp.mjs");

let db: TestDb;
let fixture: GitFixture;
const clients: Client[] = [];

beforeAll(async () => {
  execSync(`pnpm --filter @harness/mcp exec tsup --out-dir ${SMOKE_DIR}`, { cwd: path.resolve(PKG_DIR, "..", ".."), stdio: "pipe" });
  db = await createTestDb();
  fixture = await createGitRepo();
}, 180_000);

afterEach(async () => {
  // Every spawned bundle is closed, also when a test failed half way.
  for (const c of clients.splice(0)) await c.close().catch(() => {});
});

afterAll(async () => {
  await fixture?.dispose();
  await db?.dispose();
});

async function spawnBundle(databaseUrl: string): Promise<{ client: Client; transport: StdioClientTransport }> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BUNDLE],
    env: { ...(process.env as Record<string, string>), HARNESS_DATABASE_URL: databaseUrl },
    stderr: "pipe",
  });
  const client = new Client({ name: "smoke", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(transport);
  return { client, transport };
}

type Content = Array<{ type: string; text?: string }>;
const textOf = (r: unknown) => ((r as { content: Content }).content[0]!.text)!;

describe("built stdio bundle", () => {
  it("serves 26 tools, opens a session, and abandons it on disconnect while keeping the claim", async () => {
    const { client } = await spawnBundle(db.url);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(26);
    expect(tools.map((t) => t.name).sort()).toEqual([...HARNESS_TOOL_NAMES].sort());

    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const init = await call("harness_init", { repoRoot: fixture.dir, name: "smoke" });
    expect(init.isError, textOf(init)).toBeFalsy();
    const repoId = JSON.parse(textOf(init)).id as string;
    await db.prisma.repo.update({ where: { id: repoId }, data: { status: "ready" } });

    const wt = await fixture.worktree("feat/smoke");
    const ctx = await call("harness_get_context", { repoRoot: wt });
    expect(ctx.isError, textOf(ctx)).toBeFalsy();
    const sessionId = JSON.parse(textOf(ctx)).session.id as string;
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).status).toBe("open");

    const up = await call("harness_upsert_feature", {
      repoRoot: wt,
      key: "F01",
      behavior: "smoke behavior",
      verification: `node -e "require('fs').accessSync('f01.txt')"`,
    });
    expect(up.isError, textOf(up)).toBeFalsy();
    const claim = await call("harness_claim_task", { repoRoot: wt, key: "F01" });
    expect(claim.isError, textOf(claim)).toBeFalsy();

    await client.close();
    const stop = Date.now() + 5000;
    let status = "open";
    while (Date.now() < stop) {
      status = (await db.prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).status;
      if (status === "abandoned") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(status).toBe("abandoned");
    const feature = await db.prisma.feature.findFirstOrThrow({ where: { repoId, key: "F01" } });
    expect(feature.state).toBe("active");
    expect(feature.claimWorktree).toBe(normalizePath(wt));
    expect(feature.claimBranch).toBe("feat/smoke");
  }, 90_000);

  it("a database that is down is a tool error naming docker compose, and the process stays alive", async () => {
    const { client } = await spawnBundle("postgresql://harness:harness@127.0.0.1:1/harness");
    const r = await client.callTool({ name: "harness_get_context", arguments: { repoRoot: fixture.dir } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("docker compose up -d harness-postgres");
    // the generic invokeTool wrapper protects every other tool too
    const list = await client.callTool({ name: "harness_list_features", arguments: { repoRoot: fixture.dir } });
    expect(list.isError).toBe(true);
    expect(textOf(list)).toContain("docker compose up -d harness-postgres");
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(26);
  }, 60_000);
});

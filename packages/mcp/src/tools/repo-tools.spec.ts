import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createHarness, HarnessError, normalizePath, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { createRootResolver } from "../roots.js";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext, ToolDef } from "./types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
const fixtures: GitFixture[] = [];

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  ctx = { harness, resolveRepoRoot: async (a) => a!, reportProgress: async () => {} };
});

afterAll(async () => {
  await harness.shutdown();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

async function fixture(): Promise<GitFixture> {
  const f = await createGitRepo();
  fixtures.push(f);
  return f;
}

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);

describe("repo tools", () => {
  it("get_context on an unregistered repo is unmanaged", async () => {
    const f = await fixture();
    const r = await call("harness_get_context", { repoRoot: f.dir });
    expect(r.isError).toBeUndefined();
    expect(json(r).managed).toBe(false);
  });

  it("init then get_context is managed and records a tool_call event", async () => {
    const f = await fixture();
    const init = await call("harness_init", {
      repoRoot: f.dir,
      name: "app",
      checkCommands: [{ name: "test", command: 'node -e "process.exit(0)"' }],
    });
    expect(init.isError).toBeUndefined();
    const r = await call("harness_get_context", { repoRoot: f.dir });
    const data = json(r);
    expect(data.managed).toBe(true);
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: data.session.id, kind: "tool_call" } });
    expect(events.map((e) => e.name)).toContain("harness_get_context");
  });

  it("update_config before get_context fails with a FIX naming harness_get_context", async () => {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "cfg" });
    const r = await call("harness_update_config", { repoRoot: f.dir, description: "x" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text.startsWith("ERROR:")).toBe(true);
    expect(r.content[0]!.text).toContain("harness_get_context");
  });

  it("rejects unknown fields with VALIDATION text", async () => {
    const f = await fixture();
    const r = await call("harness_get_context", { repoRoot: f.dir, foo: 1 });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("Invalid input for harness_get_context");
    expect(r.content[0]!.text).toContain("foo");
  });

  it("an unknown tool returns an error result instead of throwing", async () => {
    const r = await call("nope", {});
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("nope");
  });

  it("handoff re-checks the refined schema (force needs a reason)", async () => {
    const f = await fixture();
    const r = await call("harness_handoff", { repoRoot: f.dir, summary: "s", force: true });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("Invalid input for harness_handoff");
  });

  it("handoff with an uncommitted file reports clean_tree, and the failed claim is recorded", async () => {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "hand" });
    const w = await f.worktree("feat/x");
    await call("harness_get_context", { repoRoot: w });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${w}/dirty.txt`, "x");
    const r = await call("harness_handoff", { repoRoot: w, summary: "s" });
    const data = json(r);
    expect(data.clean).toBe(false);
    expect(data.issues.map((i: { check: string }) => i.check)).toContain("clean_tree");
    const events = await db.prisma.sessionEvent.findMany({ where: { name: "harness_handoff" } });
    expect(events.length).toBeGreaterThan(0);
  });

  it("records a failing call once the handler has announced the session", async () => {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "fail" });
    const sid = json(await call("harness_get_context", { repoRoot: f.dir })).session.id as string;
    const defs: ToolDef[] = [
      {
        name: "boom",
        description: "d",
        input: { repoRoot: z.string().optional() },
        handler: async (_a, c) => {
          c.session?.(sid);
          throw new HarnessError({ code: "VALIDATION", error: "nope", why: "w", fix: "f" });
        },
      },
    ];
    const r = await invokeTool(defs, "boom", { repoRoot: f.dir }, ctx);
    expect(r.isError).toBe(true);
    const ev = await db.prisma.sessionEvent.findFirstOrThrow({ where: { sessionId: sid, name: "boom" } });
    expect(ev.ok).toBe(false);
    expect(ev.kind).toBe("tool_call");
  });
});

describe("failure events (I3)", () => {
  async function sessionFor() {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "ev" });
    return json(await call("harness_get_context", { repoRoot: f.dir })).session.id as string;
  }
  const defOf = (sid: string, throwIt: () => unknown): ToolDef[] => [
    {
      name: "boom",
      description: "d",
      input: { repoRoot: z.string().optional() },
      handler: async (_a, c) => {
        c.session?.(sid);
        throw throwIt();
      },
    },
  ];

  it("a HarnessError failure records code and error line in the event output", async () => {
    const sid = await sessionFor();
    const defs = defOf(sid, () => new HarnessError({ code: "WIP_LIMIT", error: "too many", why: "w", fix: "f" }));
    await invokeTool(defs, "boom", {}, ctx);
    const ev = await db.prisma.sessionEvent.findFirstOrThrow({ where: { sessionId: sid, name: "boom" } });
    expect(ev.output).toEqual({ ok: false, code: "WIP_LIMIT", error: "too many" });
  });

  it("an unexpected failure records INTERNAL and the message, no stack", async () => {
    const sid = await sessionFor();
    const spy = (await import("vitest")).vi.spyOn(console, "error").mockImplementation(() => {});
    await invokeTool(defOf(sid, () => new Error("kaboom")), "boom", {}, ctx);
    spy.mockRestore();
    const ev = await db.prisma.sessionEvent.findFirstOrThrow({ where: { sessionId: sid, name: "boom" } });
    expect(ev.output).toEqual({ ok: false, code: "INTERNAL", error: "kaboom" });
  });
});

describe("read tools touch the session (M4)", () => {
  it("list_features, get_run, get_doc, list_docs, list_decisions record an event and refresh lastSeenAt", async () => {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "touch" });
    const sid = json(await call("harness_get_context", { repoRoot: f.dir })).session.id as string;
    await call("harness_save_doc", { repoRoot: f.dir, slug: "d1", kind: "note", title: "t", body: "b" });
    const reads: Array<[string, Record<string, unknown>]> = [
      ["harness_list_features", {}],
      ["harness_get_run", { runId: "nope" }],
      ["harness_get_doc", { slug: "d1" }],
      ["harness_list_docs", {}],
      ["harness_list_decisions", {}],
    ];
    for (const [name, extra] of reads) {
      await db.prisma.session.update({ where: { id: sid }, data: { lastSeenAt: new Date("2000-01-01") } });
      await call(name, { repoRoot: f.dir, ...extra });
      const ev = await db.prisma.sessionEvent.findFirst({ where: { sessionId: sid, name } });
      expect(ev, name).not.toBeNull();
      const s = await db.prisma.session.findUniqueOrThrow({ where: { id: sid } });
      expect(s.lastSeenAt.getFullYear(), name).toBeGreaterThan(2000);
    }
  });

  it("a read tool without an open session still works and records nothing", async () => {
    const f = await fixture();
    await call("harness_init", { repoRoot: f.dir, name: "nosess" });
    const r = await call("harness_list_features", { repoRoot: f.dir });
    expect(r.isError).toBeUndefined();
    expect(json(r)).toEqual([]);
  });
});

const uri = (p: string) => pathToFileURL(path.resolve(p)).href;
const norm = (p: string) => normalizePath(path.resolve(p));

describe("createRootResolver", () => {
  async function connect(roots: string[] | null) {
    const server = new McpServer({ name: "t", version: "0" });
    const client = new Client(
      { name: "c", version: "0" },
      { capabilities: roots === null ? {} : { roots: { listChanged: true } } },
    );
    let current = roots ?? [];
    if (roots !== null) {
      client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: current.map((uri) => ({ uri })) }));
    }
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return { server, client, setRoots: (r: string[]) => (current = r) };
  }

  it("uses an absolute explicit arg, rejects a relative one", async () => {
    const { server } = await connect(null);
    const resolve = createRootResolver(server);
    expect(await resolve(path.resolve("w/app"))).toBe(path.resolve("w/app"));
    await expect(resolve("rel/path")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("two roots and no arg is VALIDATION mentioning repoRoot", async () => {
    const { server } = await connect([uri("w/a"), uri("w/b")]);
    await expect(createRootResolver(server)(undefined)).rejects.toThrow(/repoRoot/);
  });

  it("no roots capability is VALIDATION", async () => {
    const { server } = await connect(null);
    await expect(createRootResolver(server)(undefined)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("one root resolves to its normalized path, and the cache follows roots/list_changed", async () => {
    const { server, client, setRoots } = await connect([uri("w/app")]);
    const resolve = createRootResolver(server);
    expect(await resolve(undefined)).toBe(norm("w/app"));
    setRoots([uri("w/other")]);
    expect(await resolve(undefined)).toBe(norm("w/app")); // cached
    await client.sendRootsListChanged();
    await new Promise((r) => setTimeout(r, 50));
    expect(await resolve(undefined)).toBe(norm("w/other"));
  });
});

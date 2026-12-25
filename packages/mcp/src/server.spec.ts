import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createHarness, HARNESS_TOOL_NAMES, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type TestDb } from "@harness/core/testing";
import { createMcpServer } from "./server.js";
import { PROMPTS } from "./prompts.js";

let db: TestDb;
let harness: Harness;
let client: Client;

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  const server = createMcpServer(harness);
  client = new Client({ name: "c", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterAll(async () => {
  await client.close();
  await harness.shutdown();
  await db.dispose();
});

const promptText = async (name: string, args?: Record<string, string>) => {
  const r = await client.getPrompt({ name, arguments: args });
  return r.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
};

describe("createMcpServer", () => {
  it("works on the machine it is given, which reads the client's root as the client sent it", async () => {
    const f = await createGitRepo();
    const root = pathToFileURL(f.dir).href;
    const seen: string[] = [];
    const { ops } = harness.localMachine;
    const machine = {
      ...harness.localMachine,
      ops: {
        ...ops,
        inspectWorktree: (r: string) => {
          seen.push(r);
          return ops.inspectWorktree(r);
        },
      },
    };
    const other = new Client({ name: "c", version: "0" }, { capabilities: { roots: {} } });
    other.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: root }] }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([createMcpServer(harness, { machine }).connect(a), other.connect(b)]);
      const r = await other.callTool({ name: "harness_get_context", arguments: {} });
      expect(r.isError).toBeUndefined();
      expect(seen).toEqual([root]);
    } finally {
      await other.close();
      await f.dispose();
    }
  });

  it("instructions carry the operating rules", () => {
    const text = client.getInstructions() ?? "";
    expect(text).toContain("harness_get_context");
    expect(text).toContain("Co-authored-by");
  });

  it("lists the 26 tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...HARNESS_TOOL_NAMES].sort());
  });

  it("lists the 6 prompts", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(
      ["harness-dispatch", "harness-end", "harness-init", "harness-plan", "harness-start", "harness-worker"],
    );
  });

  it("harness-dispatch renders maxWorkers, the worker prompt and ready listing; never merges", async () => {
    const t = await promptText("harness-dispatch", { maxWorkers: "5" });
    expect(t).toContain("up to 5 workers");
    expect(t).toContain("harness-worker");
    expect(t).toContain("harness_list_features");
    expect(t).toMatch(/never merge/i);
    expect(await promptText("harness-dispatch")).toContain("up to 3 workers");
    expect(await promptText("harness-dispatch", { maxWorkers: "abc" })).toContain("up to 3 workers");
  });

  it("harness-worker names the worker loop tools", async () => {
    const t = await promptText("harness-worker");
    for (const n of ["harness_get_context", "harness_claim_task", "harness_verify_feature", "harness_handoff"]) expect(t).toContain(n);
  });

  it("harness-plan substitutes the goal", async () => {
    expect(await promptText("harness-plan", { goal: "ship billing" })).toContain("ship billing");
  });

  it("harness-plan asks for each task's plan section as its description", async () => {
    expect(await promptText("harness-plan")).toContain("`description`");
  });

  it("harness-plan works without a goal (M3)", async () => {
    expect(await promptText("harness-plan", {})).toContain("ask the user for the goal");
    expect(await promptText("harness-plan")).toContain("ask the user for the goal");
  });

  it("every worktree prompt says to pass repoRoot on every call (I1)", async () => {
    for (const n of ["harness-worker", "harness-start", "harness-end", "harness-plan", "harness-dispatch"]) {
      expect(await promptText(n), n).toContain("on EVERY harness call");
    }
  });

  it("worker and end prompts have an exit when the task cannot pass (I2)", async () => {
    for (const n of ["harness-worker", "harness-end"]) {
      const t = await promptText(n);
      expect(t, n).toContain("harness_release_task");
      expect(t, n).toContain('to: "blocked"');
      expect(t, n).toContain("pauseNote");
    }
    expect(await promptText("harness-dispatch")).toContain("harness_release_task");
  });

  it("prompts that open a session hand it off (M13), except harness-start", async () => {
    for (const n of ["harness-init", "harness-plan", "harness-dispatch", "harness-worker"]) {
      expect(await promptText(n), n).toContain("harness_handoff");
    }
    expect(await promptText("harness-init")).toMatch(/harness_handoff/);
    expect(await promptText("harness-start")).not.toContain("harness_handoff");
  });

  it("every harness_* token in prompts is a real tool", () => {
    const known = new Set<string>(HARNESS_TOOL_NAMES);
    for (const p of PROMPTS) {
      for (const t of p.render({ goal: "g", maxWorkers: "3" }).match(/\bharness_[a-z_]+/g) ?? []) expect(known.has(t)).toBe(true);
    }
  });

  it("an unknown extra key is rejected with the harness VALIDATION text naming the key", async () => {
    const r = await client.callTool({ name: "harness_get_doc", arguments: { slug: "x", bogus: 1 } });
    const text = (r.content as Array<{ text: string }>)[0]!.text;
    expect(r.isError).toBe(true);
    expect(text).toContain("ERROR: Invalid input for harness_get_doc");
    expect(text).toContain("WHY:");
    expect(text).toContain("bogus");
    expect(text).toContain("FIX:");
  });

  it("a wrong type is rejected with the harness VALIDATION text", async () => {
    const r = await client.callTool({ name: "harness_get_doc", arguments: { slug: 5 } });
    const text = (r.content as Array<{ text: string }>)[0]!.text;
    expect(r.isError).toBe(true);
    expect(text).toContain("ERROR: Invalid input for harness_get_doc");
    expect(text).toContain("slug");
    expect(text).not.toContain("Input validation error");
  });

  it("tools/list still advertises properties and required fields", async () => {
    const { tools } = await client.listTools();
    const t = tools.find((x) => x.name === "harness_upsert_feature")!;
    expect(Object.keys(t.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["key", "behavior", "verification"]));
    expect(t.inputSchema.required?.length).toBeGreaterThan(0);
    const get = tools.find((x) => x.name === "harness_get_doc")!;
    expect(get.inputSchema.required).toContain("slug");
  });
});

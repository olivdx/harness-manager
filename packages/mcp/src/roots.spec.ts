import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizePath } from "@harness/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createRootResolver } from "./roots.js";

const uri = (p: string) => pathToFileURL(path.resolve(p)).href;
const norm = (p: string) => normalizePath(path.resolve(p));

async function connect(handler: () => Promise<{ roots: Array<{ uri: string }> }>, listChanged = true) {
  const server = new McpServer({ name: "t", version: "0" });
  const client = new Client({ name: "c", version: "0" }, { capabilities: { roots: listChanged ? { listChanged: true } : {} } });
  client.setRequestHandler(ListRootsRequestSchema, handler);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { server, client };
}

describe("createRootResolver hardening", () => {
  it("a failing roots/list becomes VALIDATION with the cause in WHY", async () => {
    const { server } = await connect(async () => {
      throw new Error("client exploded");
    });
    const err = await createRootResolver(server)(undefined).catch((e) => e);
    expect(err).toMatchObject({ code: "VALIDATION" });
    expect(String(err.why)).toContain("client exploded");
    expect(String(err.fix)).toContain("repoRoot");
  });

  it("a stale roots/list reply cannot overwrite an invalidation", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const { server, client } = await connect(async () => {
      calls += 1;
      if (calls === 1) {
        await gate;
        return { roots: [{ uri: uri("w/old") }] };
      }
      return { roots: [{ uri: uri("w/new") }] };
    });
    const resolve = createRootResolver(server);
    const first = resolve(undefined);
    await new Promise((r) => setTimeout(r, 30));
    await client.sendRootsListChanged();
    await new Promise((r) => setTimeout(r, 30));
    release();
    expect(await first).toBe(norm("w/old")); // the in-flight caller still gets its answer
    expect(await resolve(undefined)).toBe(norm("w/new")); // but the stale reply was not cached
    expect(calls).toBe(2);
  });

  it("does not cache when the client cannot announce roots changes", async () => {
    let calls = 0;
    let current = uri("w/one");
    const { server } = await connect(async () => {
      calls += 1;
      return { roots: [{ uri: current }] };
    }, false);
    const resolve = createRootResolver(server);
    expect(await resolve(undefined)).toBe(norm("w/one"));
    current = uri("w/two");
    expect(await resolve(undefined)).toBe(norm("w/two"));
    expect(calls).toBe(2);
  });
});

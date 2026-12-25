import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertTemporary } from "./isolation.js";
import { startPlug, type Plug, type Timing } from "../proxy.js";

export interface Agent {
  client: Client;
  plug: Plug;
  /** The list_changed notifications received, in order. */
  changes: string[];
  /** What the plug logged. */
  log: string[];
  toolNames(): Promise<string[]>;
  /** The text of a tool's answer, and whether it is an error. */
  call(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /** The data of a tool's answer; rejects with its text when it failed. */
  ok(name: string, args?: Record<string, unknown>): Promise<any>;
}

/** An agent's client connected to a plug in this process; `home` keeps the plug off the real ~/.harness. */
export async function connectAgent(o: {
  url: string;
  key: string;
  home: string;
  name?: string;
  version?: string;
  roots?: string[];
  timing?: Partial<Timing>;
}): Promise<Agent> {
  assertTemporary(o.home);
  const log: string[] = [];
  const changes: string[] = [];
  const [agentSide, plugSide] = InMemoryTransport.createLinkedPair();
  const plug = await startPlug({
    config: { url: o.url, key: o.key, maxParallelRuns: 2 },
    transport: plugSide,
    home: o.home,
    timing: o.timing,
    log: (line) => log.push(line),
  });
  const client = new Client(
    { name: o.name ?? "agent", version: o.version ?? "1" },
    { capabilities: o.roots ? { roots: { listChanged: true } } : {} },
  );
  const { roots } = o;
  if (roots) client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: roots.map((uri) => ({ uri })) }));
  client.fallbackNotificationHandler = async (n) => {
    changes.push(n.method);
  };
  await client.connect(agentSide);
  const call: Agent["call"] = async (name, args = {}) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: r.content[0]?.text ?? "", isError: r.isError === true };
  };
  return {
    client,
    plug,
    changes,
    log,
    toolNames: async () => (await client.listTools()).tools.map((t) => t.name),
    call,
    async ok(name, args) {
      const r = await call(name, args);
      if (r.isError) throw new Error(r.text);
      return JSON.parse(r.text);
    },
  };
}

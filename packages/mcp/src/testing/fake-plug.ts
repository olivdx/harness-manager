import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { HEADERS, MACHINE_METHOD, PROTOCOL_VERSION, localOps, serveOps, type MachineOps } from "@harness/core/machine";
import { z } from "zod";

export interface FakePlugOptions {
  /** The centre's MCP endpoint, e.g. http://127.0.0.1:4000/mcp. */
  url: string;
  key: string;
  client?: { name: string; version: string };
  /** The protocol header; null sends none. */
  protocol?: string | null;
  maxParallel?: number;
  /** Runs before the connection opens, to change what the plug answers. */
  prepare?: (client: Client) => void;
  ops?: MachineOps;
}

export interface FakePlug {
  client: Client;
  transport: StreamableHTTPClientTransport;
  /** Calls a tool and returns its data; rejects with the tool's text when it failed. */
  call(name: string, args: Record<string, unknown>): Promise<any>;
  /** Ends the MCP session, as a client that closes normally. */
  close(): Promise<void>;
}

const MachineRequest = z.object({ method: z.literal(MACHINE_METHOD), params: z.object({}).passthrough() });

/** A plug for tests: a machine with a key that works on this disk, connected over real HTTP. */
export async function connectFakePlug(o: FakePlugOptions): Promise<FakePlug> {
  const protocol = o.protocol === undefined ? String(PROTOCOL_VERSION) : o.protocol;
  const transport = new StreamableHTTPClientTransport(new URL(o.url), {
    requestInit: {
      headers: {
        authorization: `Bearer ${o.key}`,
        ...(protocol === null ? {} : { [HEADERS.protocol]: protocol }),
        [HEADERS.maxParallel]: String(o.maxParallel ?? 2),
      },
    },
  });
  const client = new Client(o.client ?? { name: "fake-plug", version: "1.0.0" }, { capabilities: {} });
  const serve = serveOps(o.ops ?? localOps());
  client.setRequestHandler(MachineRequest, async (req, extra) => (await serve(req.params, extra.signal)) as Record<string, unknown>);
  o.prepare?.(client);
  await client.connect(transport);
  return {
    client,
    transport,
    async call(name, args) {
      const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      const text = r.content[0]?.text ?? "";
      if (r.isError) throw new Error(text);
      return JSON.parse(text);
    },
    async close() {
      await transport.terminateSession().catch(() => {});
      await client.close();
    },
  };
}

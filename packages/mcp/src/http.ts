import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { isAllowedHost, isAllowedOrigin, type Harness } from "@harness/core";
import { createMcpServer } from "./server.js";

const DEFAULT_IDLE_MINUTES = 120;
const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

export interface McpHttpOptions {
  /** An MCP session without a request for longer than this is closed. Default: HARNESS_MCP_IDLE_MINUTES (120) minutes. */
  idleMs?: number;
  /** Clock in ms (tests inject one). Default: Date.now. */
  now?: () => number;
  /** How often sweepIdle runs; 0 means no timer. Default: 60 000. */
  sweepIntervalMs?: number;
}

export interface McpHttpHandler {
  /** Serves one POST/GET/DELETE on /mcp; `body` is the parsed JSON body (undefined for GET/DELETE). */
  handle(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>;
  sessionCount(): number;
  /** Closes the MCP sessions idle past idleMs and returns how many it closed. */
  sweepIdle(): Promise<number>;
  /** Stops the sweep timer and closes every MCP session. */
  close(): Promise<void>;
}

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
  /** Harness sessions a tool call of this MCP session touched. */
  touched: Set<string>;
}

function idleMsFromEnv(): number {
  const raw = process.env.HARNESS_MCP_IDLE_MINUTES?.trim();
  const minutes = raw !== undefined && /^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0 ? Number(raw) : DEFAULT_IDLE_MINUTES;
  return minutes * 60_000;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

const report = (what: string) => (e: unknown) =>
  console.error(`harness-mcp: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);

/**
 * MCP over Streamable HTTP, one McpServer + transport per MCP session (`Mcp-Session-Id`).
 * A harness session belongs to the MCP session that touched it last; when an MCP session ends
 * (DELETE, idle sweep or close()), the open harness sessions it still owns are abandoned.
 */
export function createMcpHttpHandler(harness: Harness, opts: McpHttpOptions = {}): McpHttpHandler {
  const idleMs = opts.idleMs ?? idleMsFromEnv();
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, McpSession>();
  /** Harness session id → the MCP session that touched it last. */
  const lastOwner = new Map<string, string>();

  /** Forgets the MCP session and abandons the open harness sessions it still owns. Idempotent. */
  async function release(mcpId: string): Promise<McpSession | undefined> {
    const s = sessions.get(mcpId);
    if (!s) return undefined;
    sessions.delete(mcpId);
    const owned = [...s.touched].filter((id) => lastOwner.get(id) === mcpId);
    for (const id of owned) lastOwner.delete(id);
    await Promise.all(owned.map((id) => harness.sessions.abandonIfOpen(id).catch(report(`abandoning session ${id}`))));
    return s;
  }

  async function end(mcpId: string): Promise<void> {
    const s = await release(mcpId);
    await s?.server.close().catch(report(`closing MCP session ${mcpId}`));
  }

  async function open(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    let mcpId: string | undefined;
    const server = createMcpServer(harness, {
      onHarnessSession: (id) => {
        const s = mcpId === undefined ? undefined : sessions.get(mcpId);
        if (!s) return; // the MCP session already ended
        s.touched.add(id);
        lastOwner.set(id, mcpId!);
      },
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        mcpId = id;
        sessions.set(id, { transport, server, lastSeen: now(), touched: new Set() });
      },
      // DELETE: awaited before the 200 goes out, so the client sees its harness sessions already abandoned.
      onsessionclosed: async (id) => {
        await release(id);
      },
    });
    // Any other close (e.g. the transport failing) still releases the session.
    transport.onclose = () => {
      if (mcpId !== undefined) void release(mcpId).catch(report(`releasing MCP session ${mcpId}`));
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  const timer =
    opts.sweepIntervalMs === 0
      ? undefined
      : setInterval(() => void sweepIdle().catch(report("idle sweep")), opts.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);
  timer?.unref();

  async function sweepIdle(): Promise<number> {
    const t = now();
    const idle = [...sessions].filter(([, s]) => t - s.lastSeen > idleMs).map(([id]) => id);
    await Promise.all(idle.map(end));
    return idle.length;
  }

  return {
    async handle(req, res, body) {
      if (!isAllowedHost(req.headers.host)) return sendJson(res, 403, { error: "forbidden host" });
      if (!isAllowedOrigin(req.headers.origin)) return sendJson(res, 403, { error: "forbidden origin" });

      const raw = req.headers["mcp-session-id"];
      const mcpId = Array.isArray(raw) ? raw[0] : raw;
      if (mcpId !== undefined) {
        const s = sessions.get(mcpId);
        if (!s) return sendJson(res, 404, rpcError(-32001, "Session not found"));
        s.lastSeen = now();
        return s.transport.handleRequest(req, res, body);
      }
      if (req.method !== "POST" || !isInitializeRequest(body)) {
        return sendJson(res, 400, rpcError(-32000, "Bad Request: no valid Mcp-Session-Id; send initialize first"));
      }
      return open(req, res, body);
    },
    sessionCount: () => sessions.size,
    sweepIdle,
    async close() {
      if (timer) clearInterval(timer);
      await Promise.all([...sessions.keys()].map(end));
    },
  };
}

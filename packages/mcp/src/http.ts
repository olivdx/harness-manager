import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest, type InitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { defaultMaxParallelRuns, isAllowedHost, isAllowedOrigin, type Harness, type Machine } from "@harness/core";
import { HEADERS, PROTOCOL_VERSION } from "@harness/core/machine";
import { createOwnership } from "./ownership.js";
import { linkRemoteMachine } from "./remote-machine.js";
import { createMcpServer } from "./server.js";

const DEFAULT_IDLE_MINUTES = 120;
const DEFAULT_SWEEP_INTERVAL_MS = 15_000;
/** A plug pings every 30 s: this much silence means that it is gone. */
const KEYED_IDLE_MS = 90_000;
const MAX_PARALLEL_CAP = 256;

export interface McpHttpOptions {
  /**
   * A keyless MCP session without a request for longer than this is closed. Default: HARNESS_MCP_IDLE_MINUTES (120)
   * minutes. A session with a key is closed after 90 s.
   */
  idleMs?: number;
  /** Clock in ms (tests inject one). Default: Date.now. */
  now?: () => number;
  /** How often sweepIdle runs; 0 means no timer. Default: 15 000. */
  sweepIntervalMs?: number;
}

export interface McpHttpHandler {
  /** Serves one POST/GET/DELETE on /mcp; `body` is the parsed JSON body (undefined for GET/DELETE). */
  handle(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>;
  sessionCount(): number;
  /** Closes the MCP sessions idle past their limit and returns how many it closed. */
  sweepIdle(): Promise<number>;
  /** Stops the sweep timer and closes every MCP session. */
  close(): Promise<void>;
}

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
  /** Undefined until the client's initialize was accepted. */
  mcpId?: string;
  /** This session in `ownership`. */
  owner: string;
  /** The machine whose key every request must carry; null for a keyless client. */
  keyOf: string | null;
  machineId: string;
  released: boolean;
  disconnect(): void;
  /** Ends what the machine does for this connection. */
  closed: AbortController;
  streamLost(): void;
}

/** A client that may talk to the centre; `key` is null for a keyless one, which works as the local machine. */
interface Caller {
  id: string;
  name: string;
  key: string | null;
}

function idleMsFromEnv(): number {
  const raw = process.env.HARNESS_MCP_IDLE_MINUTES?.trim();
  const minutes = raw !== undefined && /^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0 ? Number(raw) : DEFAULT_IDLE_MINUTES;
  return minutes * 60_000;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const HOW_TO_GET_A_KEY =
  "Issue a key for this machine on the dashboard's Machines page and set it as HARNESS_KEY for harness-mcp.";
const NEEDS_KEY = `Unauthorized: this centre only accepts clients with a machine key. ${HOW_TO_GET_A_KEY}`;
const BAD_KEY = `Unauthorized: this machine key is unknown, replaced or revoked. ${HOW_TO_GET_A_KEY}`;
const OTHER_KEY = "Unauthorized: this MCP session belongs to another machine or key. Connect again.";

function header(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

function maxParallelOf(req: IncomingMessage): number {
  const raw = header(req, HEADERS.maxParallel)?.trim() ?? "";
  return /^[1-9]\d{0,5}$/.test(raw) ? Math.min(Number(raw), MAX_PARALLEL_CAP) : defaultMaxParallelRuns();
}

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

const report = (what: string) => (e: unknown) =>
  console.error(`harness-mcp: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);

/**
 * MCP over Streamable HTTP, one McpServer + transport per MCP session (`Mcp-Session-Id`).
 * With a machine's key the client is a plug, and the session works on the plug's machine; without one it
 * works on this machine. When an MCP session ends (DELETE, idle sweep, a replaced or revoked key, or close()),
 * its runs on a plug's machine stop, and the open harness sessions that no other live one uses are abandoned.
 */
export function createMcpHttpHandler(harness: Harness, opts: McpHttpOptions = {}): McpHttpHandler {
  const idleMs = opts.idleMs ?? idleMsFromEnv();
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, McpSession>();
  const ownership = createOwnership();

  const abandon = (id: string): Promise<unknown> =>
    harness.sessions.abandonIfOpen(id).catch(report(`abandoning session ${id}`));

  const refuse = (res: ServerResponse, message: string): void => {
    res.setHeader("www-authenticate", "Bearer");
    sendJson(res, 401, rpcError(-32000, message));
  };

  /** Who sent the request; answers it and returns undefined when that is nobody the centre knows. */
  async function identify(req: IncomingMessage, res: ServerResponse): Promise<Caller | undefined> {
    const authorization = header(req, "authorization");
    if (authorization === undefined) {
      if (harness.machines.allowKeyless) return { id: harness.localMachine.id, name: harness.localMachine.name, key: null };
      refuse(res, NEEDS_KEY);
      return undefined;
    }
    const key = /^bearer +(\S.*)$/i.exec(authorization)?.[1];
    try {
      const machine = key === undefined ? null : await harness.machines.authenticate(key);
      if (machine && key !== undefined) return { ...machine, key };
      refuse(res, BAD_KEY);
    } catch {
      // The error is not logged: it may quote what was looked up.
      console.error("harness-mcp: a machine key could not be checked: the database did not answer");
      sendJson(res, 503, rpcError(-32000, "The centre cannot check the machine key now: its database is unavailable. Try again."));
    }
    return undefined;
  }

  /** Forgets the MCP session, stops its machine's work and abandons the harness sessions only it used. Idempotent. */
  async function release(s: McpSession): Promise<void> {
    if (s.released) return;
    s.released = true;
    if (s.mcpId !== undefined) sessions.delete(s.mcpId);
    s.disconnect();
    // Before the transport closes, so that a plug still hears which commands to stop.
    if (s.keyOf !== null) s.closed.abort();
    await Promise.all(ownership.end(s.owner).map(abandon));
  }

  async function end(s: McpSession): Promise<void> {
    await release(s);
    await s.server.close().catch(report("closing an MCP session"));
  }

  function heardFrom(s: McpSession): void {
    s.lastSeen = now();
    void harness.machines.seen(s.machineId, new Date(s.lastSeen)).catch(report("storing when a machine was last seen"));
  }

  async function open(req: IncomingMessage, res: ServerResponse, body: InitializeRequest, caller: Caller): Promise<void> {
    const owner = randomUUID();
    const closed = new AbortController();
    const link =
      caller.key === null
        ? undefined
        : linkRemoteMachine({
            id: caller.id,
            name: caller.name,
            maxParallelRuns: maxParallelOf(req),
            closed: closed.signal,
            server: () => server,
          });
    const machine = link?.machine ?? harness.localMachine;
    const server: McpServer = createMcpServer(harness, {
      machine,
      // A call still running when its MCP session ended touches late: abandon unless a live session uses it.
      onHarnessSession: (id) => {
        if (ownership.touch(owner, id)) void abandon(id);
      },
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        if (s.released) return void transport.close();
        s.mcpId = id;
        sessions.set(id, s);
      },
      // DELETE: awaited before the 200 goes out, so the client sees its harness sessions already abandoned.
      onsessionclosed: () => release(s),
    });
    const s: McpSession = {
      transport,
      server,
      lastSeen: now(),
      owner,
      keyOf: caller.key === null ? null : caller.id,
      machineId: machine.id,
      released: false,
      closed,
      streamLost: () => link?.streamLost(),
      disconnect: harness.machines.connect(machine, () => void end(s).catch(report("closing an MCP session")), {
        keyed: caller.key !== null,
        client: body.params.clientInfo,
        lastSeenAt: () => new Date(s.lastSeen),
        sessions: () => ownership.touchedBy(owner),
      }),
    };
    ownership.open(owner);
    try {
      // The key may have been replaced or revoked after it was checked and before `connect` could be told.
      if (caller.key !== null && !(await identify(req, res))) return;
      // Any other close (e.g. the transport failing) still releases the session.
      transport.onclose = () => void release(s).catch(report("releasing an MCP session"));
      await server.connect(transport);
      heardFrom(s);
      await transport.handleRequest(req, res, body);
    } finally {
      if (s.mcpId === undefined) await end(s);
    }
    if (s.keyOf !== null && !s.released) pruneSkills(machine);
  }

  /** In the background: removes the skills that were uninstalled while the machine was away. */
  function pruneSkills(machine: Machine): void {
    const failed = report(`removing uninstalled skills from ${machine.name}`);
    // A client that is gone again is no failure: its next connection prunes.
    void harness.skills.prune(machine).catch((e: unknown) => machine.closed.aborted || failed(e));
  }

  const timer =
    opts.sweepIntervalMs === 0
      ? undefined
      : setInterval(() => void sweepIdle().catch(report("idle sweep")), opts.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);
  timer?.unref();

  async function sweepIdle(): Promise<number> {
    const t = now();
    const idle = [...sessions.values()].filter((s) => t - s.lastSeen > (s.keyOf === null ? idleMs : KEYED_IDLE_MS));
    await Promise.all(idle.map(end));
    return idle.length;
  }

  return {
    async handle(req, res, body) {
      if (!isAllowedHost(req.headers.host)) return sendJson(res, 403, { error: "forbidden host" });
      if (!isAllowedOrigin(req.headers.origin)) return sendJson(res, 403, { error: "forbidden origin" });
      const caller = await identify(req, res);
      if (!caller) return;

      const mcpId = header(req, "mcp-session-id");
      if (mcpId !== undefined) {
        const s = sessions.get(mcpId);
        if (!s) return sendJson(res, 404, rpcError(-32001, "Session not found"));
        if (s.keyOf !== (caller.key === null ? null : caller.id)) return refuse(res, OTHER_KEY);
        heardFrom(s);
        if (req.method === "GET") res.once("close", s.streamLost);
        return s.transport.handleRequest(req, res, body);
      }
      if (req.method !== "POST" || !isInitializeRequest(body)) {
        return sendJson(res, 400, rpcError(-32000, "Bad Request: no valid Mcp-Session-Id; send initialize first"));
      }
      if (caller.key !== null) {
        const protocol = header(req, HEADERS.protocol)?.trim() ?? "";
        if (protocol !== String(PROTOCOL_VERSION)) {
          const spoken = /^\d{1,9}$/.test(protocol) ? protocol : "unknown";
          const message = `This harness-mcp speaks protocol ${spoken}; the centre needs ${PROTOCOL_VERSION}. Update harness-mcp on this machine.`;
          return sendJson(res, 400, rpcError(-32000, message));
        }
      }
      return open(req, res, body, caller);
    },
    sessionCount: () => sessions.size,
    sweepIdle,
    async close() {
      if (timer) clearInterval(timer);
      await Promise.all([...sessions.values()].map(end));
    },
  };
}

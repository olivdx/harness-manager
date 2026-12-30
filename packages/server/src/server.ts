import type { FastifyInstance } from "fastify";
import { buildApp } from "@harness/api";
import type { Harness } from "@harness/core";
import { createMcpHttpHandler, type McpHttpOptions } from "@harness/mcp";

/** A startup failure with a message meant for the log as is (no stack). */
export class HarnessServerError extends Error {
  override name = "HarnessServerError";
}

export interface StartOptions {
  harness: Harness;
  port: number;
  /** Default "127.0.0.1": the server only ever listens on loopback. */
  host?: string;
  mcp?: McpHttpOptions;
}

export interface StartedServer {
  /** e.g. `http://127.0.0.1:4000`; MCP is at `${url}/mcp`. */
  url: string;
  app: FastifyInstance;
  /**
   * Stops, in order: the reading of task progress, the MCP handler (abandons the harness sessions its MCP sessions own), Fastify,
   * `harness.shutdown()`, then `abandonForPid(process.pid)`. Idempotent. Prisma stays connected.
   */
  close(): Promise<void>;
}

/** A plug answers with whole diffs and file lists in one message: git may give it 64 MiB, more once written as JSON. */
const MCP_BODY_LIMIT = 100 * 1024 * 1024;

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

const report = (what: string) => (e: unknown) =>
  console.error(`harness-server: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);

/** One Fastify app on `host:port`: the dashboard API routes plus MCP (Streamable HTTP) at /mcp. */
export async function startServer(opts: StartOptions): Promise<StartedServer> {
  const { harness, port } = opts;
  const host = opts.host ?? "127.0.0.1";
  const app = await buildApp(harness, {
    fastify: {
      // An MCP request can stream for as long as its tool runs (a verification run takes minutes), and
      // the standalone GET stream stays open for the whole session: no request or socket timeout.
      requestTimeout: 0,
      connectionTimeout: 0,
      // On close, cut whatever the MCP handler left open instead of waiting for it.
      forceCloseConnections: true,
    },
  });
  const mcp = createMcpHttpHandler(harness, opts.mcp);
  let closing: Promise<void> | undefined;

  // Fastify parses the JSON body (POST); GET/DELETE arrive without one. The transport writes the raw
  // response (SSE or JSON) itself, so the reply is hijacked from Fastify.
  app.all("/mcp", { bodyLimit: MCP_BODY_LIMIT }, async (req, reply) => {
    // close() tears the MCP handler down before Fastify stops listening: nothing new may start meanwhile.
    if (closing) return reply.code(503).send(rpcError(-32000, "harness-server is shutting down"));
    reply.hijack();
    try {
      await mcp.handle(req.raw, reply.raw, req.body);
    } catch (e) {
      report(`${req.method} /mcp`)(e);
      const res = reply.raw;
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify(rpcError(-32603, "Internal error")));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  try {
    await app.listen({ port, host });
  } catch (e) {
    await mcp.close();
    await app.close();
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new HarnessServerError(`port ${port} on ${host} is already in use`);
    }
    if ((e as NodeJS.ErrnoException).code === "EACCES") {
      throw new HarnessServerError(
        `port ${port} on ${host} is not allowed (EACCES): Windows may have reserved it; check "netsh int ipv4 show excludedportrange protocol=tcp" or set HARNESS_SERVER_PORT`,
      );
    }
    throw e;
  }

  harness.progress.start();

  const address = app.server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : port;
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${boundPort}`;

  const close = (): Promise<void> => {
    closing ??= (async () => {
      harness.progress.stop();
      await mcp.close().catch(report("closing MCP sessions"));
      await app.close().catch(report("closing the HTTP server"));
      await harness.shutdown().catch(report("shutdown of runs"));
      await harness.sessions.abandonForPid(process.pid).catch(report("abandoning sessions"));
    })();
    return closing;
  };

  return { url, app, close };
}

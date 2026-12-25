import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  InitializeRequestSchema,
  LATEST_PROTOCOL_VERSION,
  RootsListChangedNotificationSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { localOps } from "@harness/core/machine";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { createCache, type Snapshot } from "./cache.js";
import { CentreLink, MaybeRunError, NotRunError, RefusedError, TIMING, type RequestOptions, type Timing } from "./centre.js";
import type { PlugConfig } from "./config.js";

export type { Timing } from "./centre.js";

const STATUS_TOOL = "harness_connection_status";
const FIRST_LISTS: Snapshot = {
  instructions: `harness-manager: the harness of this machine's repos. harness-mcp has not reached its centre yet, so its rules and tools are missing. Call ${STATUS_TOOL} to see why.`,
  tools: [
    {
      name: STATUS_TOOL,
      description: "Say whether harness-mcp is connected to the harness centre, and what to do if it is not.",
      inputSchema: { type: "object", properties: {} },
    },
  ],
  prompts: [],
};

const Anything = z.object({}).passthrough();

export interface PlugOptions {
  config: PlugConfig;
  /** The agent's side. */
  transport: Transport;
  /** Holds .harness; defaults to the user's home. */
  home?: string;
  timing?: Partial<Timing>;
  /** Takes one line without the key; defaults to stderr. */
  log?: (line: string) => void;
}

export interface Plug {
  /** Stops this machine's commands, says goodbye to the centre and closes the agent's side, within 2 s. */
  close(): Promise<void>;
}

const text = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], ...(isError ? { isError } : {}) });

/** An MCP server for one agent that passes everything on to the centre and does the centre's work on this machine. */
export async function startPlug(o: PlugOptions): Promise<Plug> {
  const { url, key } = o.config;
  const timing = { ...TIMING, ...o.timing };
  // What answers at the centre's address may send back whatever it got.
  const hideKey = (s: string) => s.replaceAll(key, "<key>");
  const write = o.log ?? ((line: string) => console.error(`harness-mcp: ${line}`));
  const log = (line: string) => write(hideKey(line));

  const cache = createCache(url, o.home);
  let current = (await cache.load()) ?? FIRST_LISTS;
  /** What the agent's lists were made from; undefined until it may be told of changes. */
  let told: Snapshot | undefined;
  let stored: Promise<void> = Promise.resolve();

  const link = new CentreLink({
    config: o.config,
    ops: localOps({ hideEnv: ["HARNESS_KEY"], ...(o.home ? { skillsDir: path.join(o.home, ".harness", "skills") } : {}) }),
    timing,
    log,
    onConnect(s) {
      current = s;
      announce();
      stored = cache.save(s).catch((e: unknown) => log(`the centre's lists could not be stored: ${String(e)}`));
    },
  });

  const serverInfo = { name: "harness-mcp", version: pkg.version };
  const capabilities = { tools: { listChanged: true }, prompts: { listChanged: true } };
  const server = new Server(serverInfo, { capabilities });

  function announce(): void {
    if (!told) return;
    const before = told;
    told = current;
    const changed = (what: "tools" | "prompts") => JSON.stringify(before[what]) !== JSON.stringify(current[what]);
    const failed = (e: unknown) => log(`the agent could not be told of new lists: ${String(e)}`);
    if (changed("tools")) server.sendToolListChanged().catch(failed);
    if (changed("prompts")) server.sendPromptListChanged().catch(failed);
  }

  /** What the agent reads when a call did not get through. */
  function explain(e: NotRunError | MaybeRunError): string {
    if (e instanceof MaybeRunError) {
      return `ERROR: the answer of the centre at ${url} was lost\nWHY: ${e.message} It may have been applied.\nFIX: Do not repeat the call yet. Check with harness_list_features or harness_get_context whether it took effect; if ${url}/health does not answer, start the centre first.`;
    }
    return `ERROR: harness-mcp could not reach the centre at ${url}\nWHY: ${hideKey(e.message)}\nFIX: ${howToFix()}`;
  }

  function howToFix(): string {
    if (!link.connected && link.problem instanceof RefusedError && link.problem.final) {
      return "Tell the user. After they changed this client's configuration or harness-mcp, they have to restart this client.";
    }
    return `Check that the centre runs: ${url}/health must answer. Then call again; harness-mcp connects by itself.`;
  }

  function status(): string {
    if (link.connected) return `Connected to ${url}. If you only see this tool, list the tools again or restart this client.`;
    return `Not connected to the centre at ${url}.\nWHY: ${hideKey(link.problem.message)}\nFIX: ${howToFix()}`;
  }

  server.setRequestHandler(InitializeRequestSchema, async ({ params }) => {
    const { roots } = params.capabilities;
    link.start({
      client: params.clientInfo,
      roots,
      listRoots: (p, signal) => server.request({ method: "roots/list", params: p }, Anything, { signal }),
    });
    await link.ready(timing.start);
    const asked = params.protocolVersion;
    const shown = current;
    server.oninitialized = () => {
      told = shown;
      announce();
    };
    return {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL_VERSION,
      capabilities,
      serverInfo,
      instructions: shown.instructions,
    };
  });
  server.setNotificationHandler(RootsListChangedNotificationSchema, () => link.rootsChanged());

  // Not registered per method: the SDK would then rebuild requests and answers from the fields it knows.
  server.fallbackRequestHandler = async ({ method, params }, extra) => {
    const token = params?._meta?.progressToken;
    const opts: RequestOptions = {
      signal: extra.signal,
      ...(token === undefined
        ? {}
        : {
            onprogress: (p) =>
              void extra
                .sendNotification({ method: "notifications/progress", params: { ...p, progressToken: token } })
                .catch(() => {}),
          }),
    };
    switch (method) {
      case "tools/list":
        return { tools: current.tools };
      case "prompts/list":
        return { prompts: current.prompts };
      case "tools/call":
        if (params?.name === STATUS_TOOL) return text(status());
        return link.request(method, params, opts).catch((e: unknown) => {
          if (e instanceof NotRunError || e instanceof MaybeRunError) return text(explain(e), true);
          throw e;
        });
      case "prompts/get":
        return link.request(method, params, opts).catch((e: unknown) => {
          throw e instanceof NotRunError || e instanceof MaybeRunError ? new Error(explain(e)) : e;
        });
      default:
        throw Object.assign(new Error("Method not found"), { code: ErrorCode.MethodNotFound });
    }
  };

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= Promise.all([link.stop(), stored]).then(() => server.close());
    return closing;
  };
  server.onclose = () => void close();
  await server.connect(o.transport);
  return { close };
}

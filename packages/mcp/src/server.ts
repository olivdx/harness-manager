import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Harness, Machine } from "@harness/core";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { INSTRUCTIONS } from "./instructions.js";
import { PROMPTS } from "./prompts.js";
import { createRootResolver } from "./roots.js";
import { ALL_TOOLS } from "./tools/index.js";
import type { ToolDef } from "./tools/types.js";
import { invokeTool } from "./tools/run-tool.js";

/**
 * The SDK validates tool args with the registered schema before the handler runs and answers its own
 * "Input validation error" text. Keep the full object schema for tools/list, but let every argument
 * through so invokeTool's strict parse owns validation and its VALIDATION error text.
 * Relies on @modelcontextprotocol/sdk 1.32.3 internals; re-check them on upgrade: zod-compat `safeParseAsync`
 * (used by McpServer.validateToolInput) calls the schema instance's own `safeParseAsync` for zod 3, and
 * `normalizeObjectSchema` returns the same v3 instance (it has `.shape`) for validation and tools/list.
 * (A ZodCatch/ZodEffects wrapper would hide `.shape`, and the SDK would then advertise an empty schema.)
 */
function passThroughSchema(shape: ToolDef["input"]): z.ZodObject<ToolDef["input"]> {
  const schema = z.object(shape);
  schema.safeParseAsync = async (data: unknown) => ({ success: true as const, data: data as never });
  return schema;
}

export interface McpServerOptions {
  /** The machine the client works on; defaults to the harness's own. */
  machine?: Machine;
  /** Called whenever a tool call touches a harness session (the HTTP host tracks which MCP session owns it). */
  onHarnessSession?: (id: string) => void;
}

export function createMcpServer(harness: Harness, opts: McpServerOptions = {}): McpServer {
  const server = new McpServer({ name: "harness-manager", version: pkg.version }, { instructions: INSTRUCTIONS });
  const machine = opts.machine ?? harness.localMachine;
  const resolveRepoRoot = createRootResolver(server);

  for (const tool of ALL_TOOLS) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: passThroughSchema(tool.input) }, async (args, extra) => {
      const progressToken = extra._meta?.progressToken;
      let counter = 0;
      const reportProgress = async (message: string): Promise<void> => {
        if (progressToken === undefined) return;
        counter += 1;
        await extra.sendNotification({
          method: "notifications/progress",
          params: { progressToken, progress: counter, message },
        });
      };
      return invokeTool(ALL_TOOLS, tool.name, args, { harness, machine, resolveRepoRoot, reportProgress, session: opts.onHarnessSession });
    });
  }

  for (const p of PROMPTS) {
    server.registerPrompt(p.name, { description: p.description, argsSchema: p.args }, (args: Record<string, string | undefined>) => ({
      messages: [{ role: "user", content: { type: "text", text: p.render(args) } }],
    }));
  }
  return server;
}

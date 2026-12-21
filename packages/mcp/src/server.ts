import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Harness } from "@harness/core";
import pkg from "../package.json" with { type: "json" };
import { INSTRUCTIONS } from "./instructions.js";
import { PROMPTS } from "./prompts.js";
import { createRootResolver } from "./roots.js";
import { ALL_TOOLS } from "./tools/index.js";
import { invokeTool } from "./tools/run-tool.js";

export function createMcpServer(harness: Harness): McpServer {
  const server = new McpServer({ name: "harness-manager", version: pkg.version }, { instructions: INSTRUCTIONS });
  const resolveRepoRoot = createRootResolver(server);

  for (const tool of ALL_TOOLS) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.input }, async (args, extra) => {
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
      return invokeTool(ALL_TOOLS, tool.name, args, { harness, resolveRepoRoot, reportProgress });
    });
  }

  for (const p of PROMPTS) {
    server.registerPrompt(p.name, { description: p.description, argsSchema: p.args }, (args: Record<string, string | undefined>) => ({
      messages: [{ role: "user", content: { type: "text", text: p.render(args) } }],
    }));
  }
  return server;
}

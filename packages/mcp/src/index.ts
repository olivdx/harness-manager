import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHarness, getPrisma } from "@harness/core";
import { loadRuntimeEnv, resolveInstallDir } from "./runtime.js";
import { createMcpServer } from "./server.js";

// stdout is the protocol channel: log to stderr only.
async function main(): Promise<void> {
  const { databaseUrl, maxParallelRuns } = loadRuntimeEnv(resolveInstallDir(import.meta.url));
  const prisma = getPrisma(databaseUrl);
  const harness = createHarness({ prisma, databaseUrl, maxParallelRuns });

  try {
    await harness.runs.sweepOrphans();
  } catch (e) {
    console.error(`harness-mcp: startup orphan sweep skipped: ${e instanceof Error ? e.message : String(e)}`);
  }

  const server = createMcpServer(harness);
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    // A run belongs to its MCP process: stop in-flight runs first, then release sessions.
    try {
      await harness.shutdown();
    } catch (e) {
      console.error(`harness-mcp: shutdown of runs failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      await harness.sessions.abandonForPid(process.pid);
    } catch (e) {
      console.error(`harness-mcp: abandoning sessions failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      await prisma.$disconnect();
    } catch {
      // best-effort
    }
    process.exit(0);
  };

  transport.onclose = () => void shutdown();
  process.stdin.once("end", () => void shutdown());
  await server.connect(transport);
}

main().catch((e) => {
  console.error(`harness-mcp: fatal: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});

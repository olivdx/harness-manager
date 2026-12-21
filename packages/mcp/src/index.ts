import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHarness, getPrisma } from "@harness/core";
import { loadRuntimeEnv, resolveInstallDir } from "./runtime.js";
import { createMcpServer } from "./server.js";

// stdout is the protocol channel: log to stderr only.
async function main(): Promise<void> {
  const { databaseUrl, maxParallelRuns } = loadRuntimeEnv(resolveInstallDir(import.meta.url));
  const prisma = getPrisma(databaseUrl);
  const harness = createHarness({ prisma, databaseUrl, maxParallelRuns });

  const server = createMcpServer(harness);
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    // The client gives us ~2 s after closing stdin before SIGTERM: release the sessions concurrently with
    // stopping runs (harness.shutdown aborts them synchronously and then waits up to 5 s for them to settle).
    const report = (what: string) => (e: unknown) =>
      console.error(`harness-mcp: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    await Promise.allSettled([
      harness.shutdown().catch(report("shutdown of runs")),
      harness.sessions.abandonForPid(process.pid).catch(report("abandoning sessions")),
    ]);
    try {
      await prisma.$disconnect();
    } catch {
      // best-effort
    }
    process.exit(0);
  };

  transport.onclose = () => void shutdown();
  process.stdin.once("end", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
  process.stdout.on("error", () => void shutdown()); // EPIPE: the client is gone
  await server.connect(transport);

  // Startup orphan sweep runs in the background so the client is not kept waiting for the handshake.
  void harness.runs.sweepOrphans().catch((e) => {
    console.error(`harness-mcp: startup orphan sweep skipped: ${e instanceof Error ? e.message : String(e)}`);
  });
}

main().catch((e) => {
  console.error(`harness-mcp: fatal: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});

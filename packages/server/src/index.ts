import path from "node:path";
import { createHarness, getPrisma } from "@harness/core";
import { loadRuntimeEnv, resolveInstallDir } from "@harness/mcp";
import { attachLogFile } from "./log.js";
import { HarnessServerError, startServer } from "./server.js";

const DEFAULT_PORT = 4000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `--log <file>`: the hidden autostart run has no console, so stderr is also written to this file. */
function logFileArg(argv: string[]): string | undefined {
  const i = argv.indexOf("--log");
  if (i === -1) return undefined;
  const file = argv[i + 1];
  if (!file || file.startsWith("--")) throw new HarnessServerError("--log needs a file path");
  return path.resolve(file);
}

function portFromEnv(): number {
  const raw = process.env.HARNESS_SERVER_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  if (!/^\d+$/.test(raw) || Number(raw) > 65535) {
    throw new HarnessServerError(`HARNESS_SERVER_PORT must be a port number (0-65535), got "${raw}"`);
  }
  return Number(raw);
}

async function main(): Promise<void> {
  const logFile = logFileArg(process.argv.slice(2));
  if (logFile) attachLogFile(logFile);
  // A crash of the hidden process must reach the log file too (Node's own report bypasses the tee).
  process.on("uncaughtException", (e) => {
    console.error(`harness-server: fatal: ${e.stack ?? e.message}`);
    process.exit(1);
  });
  process.on("unhandledRejection", (e) => {
    console.error(`harness-server: fatal: unhandled rejection: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    process.exit(1);
  });

  const { databaseUrl, maxParallelRuns } = loadRuntimeEnv(resolveInstallDir(import.meta.url));
  const port = portFromEnv(); // after loadRuntimeEnv: <install>/.env may set it
  const prisma = getPrisma(databaseUrl);
  const harness = createHarness({ prisma, databaseUrl, maxParallelRuns });

  const server = await startServer({ harness, port }).catch(async (e: unknown) => {
    await prisma.$disconnect().catch(() => {});
    throw e;
  });
  console.error(`harness-server listening on ${server.url} (MCP at /mcp)`);

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close();
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  // Windows cannot deliver a catchable SIGTERM to another process, so a parent that spawned us with an
  // IPC channel (the smoke test) asks for the same shutdown with a message; losing that parent does too.
  if (process.send) {
    process.on("message", (m) => {
      if (m === "shutdown") void shutdown();
    });
    process.once("disconnect", () => void shutdown());
  }

  // Startup orphan sweep runs in the background: the server serves (and /health answers) meanwhile.
  void harness.runs.sweepOrphans().catch((e: unknown) => {
    console.error(`harness-server: startup orphan sweep skipped: ${message(e)}`);
  });
  // The migration cannot know the host's name.
  void harness.nameLocalMachine().catch((e: unknown) => {
    console.error(`harness-server: startup machine naming skipped: ${message(e)}`);
  });
  // Sessions of an earlier server process (killed: Windows gives it no shutdown) would show as live agents.
  void harness.sessions.sweepAllDead().catch((e: unknown) => {
    console.error(`harness-server: startup session sweep skipped: ${message(e)}`);
  });
  // Rebuilds ~/.harness/skills (or HARNESS_SKILLS_DIR) when the mirror is missing or a new machine restored the DB.
  void harness.skills.syncMirror(harness.localMachine).catch((e: unknown) => {
    console.error(`harness-server: startup skill mirror sync skipped: ${message(e)}`);
  });
}

main().catch((e: unknown) => {
  if (e instanceof HarnessServerError) console.error(`harness-server: ${e.message}`);
  else console.error(`harness-server: fatal: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, readConfig, type PlugConfig } from "./config.js";
import { startPlug } from "./proxy.js";

/** The agent's client waits about 2 s before it kills this process. */
const EXIT_WITHIN_MS = 1900;

// stdout is the protocol channel: log to stderr only.
function configure(): PlugConfig {
  try {
    return readConfig(process.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`harness-mcp: ${e.message}`);
    process.exit(1);
  }
}

const config = configure();
// Nothing this process starts can inherit it.
delete process.env.HARNESS_KEY;

const plug = await startPlug({ config, transport: new StdioServerTransport() });

let closing = false;
function shutdown(code = 0): void {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(code), EXIT_WITHIN_MS);
  void plug.close().finally(() => process.exit(code));
}
process.stdin.once("end", () => shutdown());
process.stdin.once("close", () => shutdown());
process.once("SIGTERM", () => shutdown());
process.once("SIGINT", () => shutdown());
process.stdout.on("error", () => shutdown()); // EPIPE: the client is gone
process.stderr.on("error", () => {});
// A crash must not leave commands behind either.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (e: unknown) => {
    const what = e instanceof Error ? (e.stack ?? e.message) : String(e);
    console.error(`harness-mcp: fatal: ${what.replaceAll(config.key, "<key>")}`);
    shutdown(1);
  });
}

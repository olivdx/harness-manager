import { loadRuntimeEnv, resolveInstallDir } from "./runtime.js";

// Stub: Task 5 wires the real stdio server.
loadRuntimeEnv(resolveInstallDir(import.meta.url));
process.stderr.write("harness-mcp: server not wired yet\n");
process.exit(0);

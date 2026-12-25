// Library entry (`@harness/mcp`) for the host server. What clients start is packages/plug.
export { createMcpServer, type McpServerOptions } from "./server.js";
export { createMcpHttpHandler, type McpHttpHandler, type McpHttpOptions } from "./http.js";
export { loadRuntimeEnv, resolveInstallDir, type RuntimeEnv } from "./runtime.js";

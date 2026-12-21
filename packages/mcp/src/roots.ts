import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { HarnessError, normalizePath } from "@harness/core";

const LIST_ROOTS_TIMEOUT_MS = 5000;

const NEED_ROOT = (cause?: string) =>
  new HarnessError({
    code: "VALIDATION",
    error: "repoRoot is required (absolute path of your worktree)",
    why: `The client did not give exactly one workspace root, so the worktree cannot be inferred.${cause ? ` Listing roots failed: ${cause}` : ""}`,
    fix: "Pass repoRoot: the absolute path of your worktree.",
  });

const isAbsolute = (p: string) => path.isAbsolute(p) || path.win32.isAbsolute(p) || path.posix.isAbsolute(p);

export function createRootResolver(server: McpServer): (arg: string | undefined) => Promise<string> {
  let cache: string[] | undefined;
  let generation = 0;
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    generation += 1;
    cache = undefined;
  });

  return async (arg) => {
    if (arg !== undefined) {
      if (!isAbsolute(arg)) {
        throw new HarnessError({
          code: "VALIDATION",
          error: "repoRoot must be an absolute path of your worktree",
          why: `Got ${JSON.stringify(arg)}, which is relative.`,
          fix: "Pass repoRoot as the absolute path of your worktree.",
        });
      }
      return arg;
    }
    if (!server.server.getClientCapabilities()?.roots) throw NEED_ROOT();
    let uris = cache;
    if (uris === undefined) {
      const started = generation;
      try {
        const { roots } = await server.server.listRoots(undefined, { timeout: LIST_ROOTS_TIMEOUT_MS });
        uris = roots.map((r) => r.uri).filter((u) => u.startsWith("file://"));
      } catch (e) {
        throw NEED_ROOT(e instanceof Error ? e.message : String(e));
      }
      if (generation === started) cache = uris;
    }
    if (uris.length !== 1) throw NEED_ROOT();
    return normalizePath(fileURLToPath(uris[0]!));
  };
}

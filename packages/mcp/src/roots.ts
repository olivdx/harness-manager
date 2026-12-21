import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { HarnessError, normalizePath } from "@harness/core";

const NEED_ROOT = () =>
  new HarnessError({
    code: "VALIDATION",
    error: "repoRoot is required (absolute path of your worktree)",
    why: "The client did not give exactly one workspace root, so the worktree cannot be inferred.",
    fix: "Pass repoRoot: the absolute path of your worktree.",
  });

const isAbsolute = (p: string) => path.isAbsolute(p) || path.win32.isAbsolute(p) || path.posix.isAbsolute(p);

export function createRootResolver(server: McpServer): (arg: string | undefined) => Promise<string> {
  let cache: string[] | undefined;
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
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
    if (cache === undefined) {
      const { roots } = await server.server.listRoots();
      cache = roots.map((r) => r.uri).filter((u) => u.startsWith("file://"));
    }
    if (cache.length !== 1) throw NEED_ROOT();
    return normalizePath(fileURLToPath(cache[0]!));
  };
}

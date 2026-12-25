/**
 * Which live MCP sessions use which harness session: every one whose tool calls touched it. Clients in one
 * worktree share a harness session, so it ends with the last of them, not with the one that touched it last.
 */
export interface HarnessSessionOwnership {
  /** A new MCP session is live. */
  open(mcpId: string): void;
  /**
   * Records that a tool call of `mcpId` touched harness session `harnessId`. Returns true when the
   * caller must abandon it now: `mcpId` already ended (a call that was still running when it ended)
   * and no live MCP session has touched the harness session.
   */
  touch(mcpId: string, harnessId: string): boolean;
  /** The harness sessions a live MCP session has touched. */
  touchedBy(mcpId: string): string[];
  /** Ends the MCP session and returns the harness sessions no other live one has touched, to abandon. Idempotent. */
  end(mcpId: string): string[];
}

export function createOwnership(): HarnessSessionOwnership {
  /** Live MCP session → the harness sessions its tool calls touched. */
  const touched = new Map<string, Set<string>>();
  const isUsed = (harnessId: string) => [...touched.values()].some((s) => s.has(harnessId));

  return {
    open(mcpId) {
      touched.set(mcpId, new Set());
    },
    touch(mcpId, harnessId) {
      const mine = touched.get(mcpId);
      if (!mine) return !isUsed(harnessId);
      mine.add(harnessId);
      return false;
    },
    touchedBy: (mcpId) => [...(touched.get(mcpId) ?? [])],
    end(mcpId) {
      const mine = touched.get(mcpId);
      if (!mine) return [];
      touched.delete(mcpId);
      return [...mine].filter((id) => !isUsed(id));
    },
  };
}

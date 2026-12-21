/**
 * Which MCP session owns which harness session: the one whose tool call touched it last.
 * Invariant: an owner is always a live MCP session, because end() drops the entries it owned.
 */
export interface HarnessSessionOwnership {
  /** A new MCP session is live. */
  open(mcpId: string): void;
  /**
   * Records that a tool call of `mcpId` touched harness session `harnessId`. Returns true when the
   * caller must abandon it now: `mcpId` already ended (a call that was still running when it ended)
   * and no live MCP session owns the harness session.
   */
  touch(mcpId: string, harnessId: string): boolean;
  /** Ends the MCP session and returns the harness sessions it still owned, to abandon. Idempotent. */
  end(mcpId: string): string[];
}

export function createOwnership(): HarnessSessionOwnership {
  /** Live MCP session → the harness sessions its tool calls touched. */
  const touched = new Map<string, Set<string>>();
  /** Harness session → the live MCP session that touched it last. */
  const lastOwner = new Map<string, string>();

  return {
    open(mcpId) {
      touched.set(mcpId, new Set());
    },
    touch(mcpId, harnessId) {
      const mine = touched.get(mcpId);
      if (!mine) return !lastOwner.has(harnessId);
      mine.add(harnessId);
      lastOwner.set(harnessId, mcpId);
      return false;
    },
    end(mcpId) {
      const mine = touched.get(mcpId);
      if (!mine) return [];
      touched.delete(mcpId);
      const owned = [...mine].filter((id) => lastOwner.get(id) === mcpId);
      for (const id of owned) lastOwner.delete(id);
      return owned;
    },
  };
}

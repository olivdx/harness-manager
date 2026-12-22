import { describe, expect, it } from "vitest";
import { countLiveAgents } from "./live";

describe("countLiveAgents", () => {
  it("counts only rows with an open session", () => {
    const rows = [
      { sessionId: "s1", status: "working" },
      { sessionId: null, status: "paused" },
      { sessionId: null, status: "orphaned" },
      { sessionId: "s2", status: "quiet" },
    ];
    expect(countLiveAgents(rows)).toBe(2);
  });
});

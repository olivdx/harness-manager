import { describe, expect, it } from "vitest";
import { HarnessError } from "./errors.js";

describe("HarnessError", () => {
  it("renders ERROR / WHY / FIX", () => {
    const e = new HarnessError({
      code: "WIP_LIMIT",
      error: "cannot claim F04",
      why: "this worktree already holds F02 (WIP=1)",
      fix: "verify F02, or release it with a reason",
    });
    expect(e.toAgentText()).toBe(
      "ERROR: cannot claim F04\nWHY: this worktree already holds F02 (WIP=1)\nFIX: verify F02, or release it with a reason",
    );
    expect(e.message).toBe(e.toAgentText());
    expect(e.code).toBe("WIP_LIMIT");
    expect(e.name).toBe("HarnessError");
  });
});

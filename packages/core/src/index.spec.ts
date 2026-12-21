import { describe, expect, it } from "vitest";
import * as core from "./index.js";
import type { EventKind } from "./index.js";

describe("public API", () => {
  it("exports what Plan 03's MCP layer needs", () => {
    const kind: EventKind = "tool_call";
    expect(kind).toBe("tool_call");
    expect(typeof core.recordEvent).toBe("function");
    expect(typeof core.createHarness).toBe("function");
    expect(typeof core.withDbErrors).toBe("function");
    expect(typeof core.maskDatabaseUrl).toBe("function");
    expect(core.HARNESS_TOOL_NAMES).toContain("harness_get_context");
    expect(core.UNMANAGED_RULES).toContain(core.NO_TRACE_RULES);
  });
});

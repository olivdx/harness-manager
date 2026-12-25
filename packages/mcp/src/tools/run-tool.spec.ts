import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Harness, Machine } from "@harness/core";
import { invokeTool } from "./run-tool.js";
import type { ToolContext, ToolDef } from "./types.js";

const baseCtx = (over: Partial<ToolContext> = {}): ToolContext => ({
  harness: {} as Harness,
  machine: {} as Machine,
  resolveRepoRoot: async (a) => a!,
  reportProgress: async () => {},
  ...over,
});
const def = (handler: ToolDef["handler"], name = "t"): ToolDef[] => [{ name, description: "d", input: { x: z.string().optional() }, handler }];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("invokeTool hardening", () => {
  it("logs the tool name and stack of an internal error to stderr", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await invokeTool(def(async () => { throw new Error("kaboom"); }, "boom_tool"), "boom_tool", {}, baseCtx());
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain(
      "FIX: retry; if it persists check the harness server log (logs/harness-server.log) or, for the stdio fallback, the client's MCP output",
    );
    const logged = spy.mock.calls.flat().join(" ");
    expect(logged).toContain("boom_tool");
    expect(logged).toContain("kaboom");
    expect(logged).toContain("at ");
  });

  it("does not log HarnessErrors as internal errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { HarnessError } = await import("@harness/core");
    await invokeTool(def(async () => { throw new HarnessError({ code: "VALIDATION", error: "e", why: "w", fix: "f" }); }), "t", {}, baseCtx());
    expect(spy).not.toHaveBeenCalled();
  });

  it("produces valid JSON text when data is undefined", async () => {
    const r = await invokeTool(def(async () => ({ data: undefined })), "t", {}, baseCtx());
    expect(JSON.parse(r.content[0]!.text)).toBeNull();
  });

  it("a synchronously throwing reportProgress cannot crash the progress timer", async () => {
    vi.useFakeTimers();
    const reportProgress = vi.fn(() => {
      throw new Error("sync boom");
    }) as unknown as ToolContext["reportProgress"];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = invokeTool(def(async () => { await gate; return { data: 1 }; }), "t", {}, baseCtx({ reportProgress }));
    await vi.advanceTimersByTimeAsync(10_500);
    expect(reportProgress).toHaveBeenCalled();
    release();
    expect((await p).isError).toBeUndefined();
  });
});

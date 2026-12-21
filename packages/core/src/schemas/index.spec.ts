import { describe, expect, it } from "vitest";
import {
  AgentInputSchema,
  CheckCommandSchema,
  DocInputSchema,
  FeatureInputObject,
  FeatureInputSchema,
  HandoffInputObject,
  HandoffInputSchema,
  RepoConfigInputSchema,
  RepoConfigPatchSchema,
} from "./index.js";

describe("input schemas", () => {
  it("rejects bad feature keys and blocked without reason", () => {
    expect(FeatureInputSchema.safeParse({ key: "F 01", behavior: "b", verification: "v" }).success).toBe(false);
    expect(
      FeatureInputSchema.safeParse({ key: "F01", behavior: "b", verification: "v", state: "blocked" }).success,
    ).toBe(false);
  });

  it("accepts a valid feature, defaulting only state (no edit-time resets)", () => {
    const r = FeatureInputSchema.parse({ key: "F01", behavior: "b", verification: "v" });
    expect(r.state).toBe("not_started");
    expect(r).not.toHaveProperty("dependsOn");
    expect(r).not.toHaveProperty("exclusive");
  });

  it("agent and doc inputs do not default optional collections", () => {
    expect(AgentInputSchema.parse({ key: "k", role: "r", instructions: "i" })).not.toHaveProperty("tools");
    expect(DocInputSchema.parse({ kind: "note", slug: "a", title: "t", body: "b" })).not.toHaveProperty("featureKeys");
  });

  it("exposes plain object schemas with a shape for tool registration", () => {
    expect(FeatureInputObject.shape.key).toBeDefined();
    expect(HandoffInputObject.shape.summary).toBeDefined();
  });

  it("config patch injects no defaults", () => {
    expect(RepoConfigPatchSchema.parse({ name: "x" })).toEqual({ name: "x" });
    expect(RepoConfigPatchSchema.parse({})).toEqual({});
  });

  it("handoff force requires a reason", () => {
    expect(HandoffInputSchema.safeParse({ summary: "s", force: true }).success).toBe(false);
    expect(HandoffInputSchema.safeParse({ summary: "s", force: true, reason: "r" }).success).toBe(true);
  });

  it("caps timeoutSec at one day", () => {
    const check = (timeoutSec: number) => CheckCommandSchema.safeParse({ name: "t", command: "pnpm test", timeoutSec }).success;
    expect(check(86400)).toBe(true);
    expect(check(86401)).toBe(false);
    const feature = (timeoutSec: number) =>
      FeatureInputSchema.safeParse({ key: "F01", behavior: "b", verification: "v", timeoutSec }).success;
    expect(feature(86400)).toBe(true);
    expect(feature(86401)).toBe(false);
    expect(FeatureInputObject.shape.timeoutSec.safeParse(2 ** 31).success).toBe(false);
  });

  it("accepts debugPatterns and traceGuard overrides on create and patch", () => {
    const value = {
      debugPatterns: [{ pattern: "\\bbreakpoint\\(", extensions: ["py"] }, { pattern: "XXX" }],
      traceGuard: { files: ["**/AGENTS.md"], commits: ["^co-authored-by:.*claude"] },
    };
    expect(RepoConfigInputSchema.parse({ name: "n", ...value })).toMatchObject(value);
    expect(RepoConfigPatchSchema.parse(value)).toEqual(value);
    expect(RepoConfigPatchSchema.parse({ traceGuard: {} })).toEqual({ traceGuard: {} });
  });

  it("normalizes debug extensions and trims globs", () => {
    const r = RepoConfigPatchSchema.parse({
      debugPatterns: [{ pattern: "x", extensions: [".PY", " .Ts ", "js"] }],
      traceGuard: { files: ["  **/AGENTS.md "] },
    });
    expect(r.debugPatterns![0]!.extensions).toEqual(["py", "ts", "js"]);
    expect(r.traceGuard!.files).toEqual(["**/AGENTS.md"]);
    expect(RepoConfigPatchSchema.safeParse({ debugPatterns: [{ pattern: "x", extensions: ["."] }] }).success).toBe(false);
  });

  it("rejects invalid regexes, naming the pattern", () => {
    const debug = RepoConfigPatchSchema.safeParse({ debugPatterns: [{ pattern: "console.log(" }] });
    expect(debug.success).toBe(false);
    expect(JSON.stringify(debug.error!.issues)).toContain("console.log(");
    const commit = RepoConfigPatchSchema.safeParse({ traceGuard: { commits: ["[unclosed"] } });
    expect(commit.success).toBe(false);
    expect(JSON.stringify(commit.error!.issues)).toContain("[unclosed");
  });

  it("rejects empty arrays and empty globs: a guard cannot be disabled", () => {
    for (const v of [
      { debugPatterns: [] },
      { debugPatterns: [{ pattern: "x", extensions: [] }] },
      { traceGuard: { files: [] } },
      { traceGuard: { commits: [] } },
      { traceGuard: { files: [""] } },
      { traceGuard: { files: ["  "] } },
      { debugPatterns: [{ pattern: "" }] },
    ]) {
      expect(RepoConfigPatchSchema.safeParse(v).success, JSON.stringify(v)).toBe(false);
    }
  });

  it("repo config defaults and doc slug validation", () => {
    const r = RepoConfigInputSchema.parse({ name: "n" });
    expect(r.hardConstraints).toEqual([]);
    expect(r.checkCommands).toEqual([]);
    expect(DocInputSchema.safeParse({ kind: "note", slug: "Bad Slug", title: "t", body: "b" }).success).toBe(false);
    expect(DocInputSchema.safeParse({ kind: "note", slug: "ok-slug", title: "t", body: "b" }).success).toBe(true);
  });
});

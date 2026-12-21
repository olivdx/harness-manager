import { describe, expect, it } from "vitest";
import {
  AgentInputSchema,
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

  it("repo config defaults and doc slug validation", () => {
    const r = RepoConfigInputSchema.parse({ name: "n" });
    expect(r.hardConstraints).toEqual([]);
    expect(r.checkCommands).toEqual([]);
    expect(DocInputSchema.safeParse({ kind: "note", slug: "Bad Slug", title: "t", body: "b" }).success).toBe(false);
    expect(DocInputSchema.safeParse({ kind: "note", slug: "ok-slug", title: "t", body: "b" }).success).toBe(true);
  });
});

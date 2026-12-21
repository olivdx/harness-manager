import { describe, expect, it } from "vitest";
import { FeatureInputSchema, HandoffInputSchema, RepoConfigInputSchema, DocInputSchema } from "./index.js";

describe("input schemas", () => {
  it("rejects bad feature keys and blocked without reason", () => {
    expect(FeatureInputSchema.safeParse({ key: "F 01", behavior: "b", verification: "v" }).success).toBe(false);
    expect(
      FeatureInputSchema.safeParse({ key: "F01", behavior: "b", verification: "v", state: "blocked" }).success,
    ).toBe(false);
  });

  it("accepts a valid feature and applies defaults", () => {
    const r = FeatureInputSchema.parse({ key: "F01", behavior: "b", verification: "v" });
    expect(r.state).toBe("not_started");
    expect(r.dependsOn).toEqual([]);
    expect(r.exclusive).toBe(false);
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

import { describe, expect, it } from "vitest";
import { budgetSkills, searchSkills } from "./catalog.js";

const s = (name: string, description = "d") => ({ name, description });
const big = Array.from({ length: 5 }, (_, i) => s(`big:s${i}`, "x".repeat(100)));

describe("budgetSkills", () => {
  it("collapses the source that does not fit", () => {
    const r = budgetSkills([...big, s("kit:a")], [], 200);
    expect(r).toEqual({ skills: [s("kit:a")], skillSources: [{ source: "big", count: 5 }] });
  });

  it("always lists required skills", () => {
    const r = budgetSkills([...big, s("kit:a")], ["big:s3", "gone:x"], 200);
    expect(r.skills.map((k) => k.name)).toEqual(["big:s3", "kit:a"]);
    expect(r.skillSources).toEqual([{ source: "big", count: 5 }]);
  });

  it("lists everything within the budget, sorted by name", () => {
    expect(budgetSkills([s("kit:b"), s("kit:a"), s("abc:z", "longer text")])).toEqual({
      skills: [s("abc:z", "longer text"), s("kit:a"), s("kit:b")],
      skillSources: [],
    });
  });
});

describe("searchSkills", () => {
  it("ranks name matches first and reports the total", () => {
    const all = [s("b:other", "plot data"), s("a:plot", "draw"), s("c:none")];
    expect(searchSkills(all, { query: "PLOT", limit: 1 })).toEqual({ skills: [s("a:plot", "draw")], total: 2 });
    expect(searchSkills(all, { query: "plot", source: "b" }).skills).toEqual([s("b:other", "plot data")]);
  });

  it("returns at most 10 skills by default", () => {
    const all = Array.from({ length: 12 }, (_, i) => s(`a:plot${i}`));
    const r = searchSkills(all, { query: "plot" });
    expect(r.skills).toHaveLength(10);
    expect(r.total).toBe(12);
  });

  it("returns nothing for punctuation or no match", () => {
    expect(searchSkills([s("a:b")], { query: "?!" })).toEqual({ skills: [], total: 0 });
    expect(searchSkills([s("a:b")], { query: "zzz" })).toEqual({ skills: [], total: 0 });
  });
});

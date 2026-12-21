import { describe, expect, it } from "vitest";
import { createOwnership } from "./ownership.js";

describe("harness session ownership", () => {
  it("an ended MCP session gives back only the harness sessions it still owns, once", () => {
    const o = createOwnership();
    o.open("A");
    o.open("B");
    expect(o.touch("A", "x")).toBe(false);
    expect(o.touch("A", "y")).toBe(false);
    expect(o.touch("B", "y")).toBe(false); // B is now the last toucher of y
    expect(o.end("A")).toEqual(["x"]);
    expect(o.end("A")).toEqual([]);
    expect(o.end("B")).toEqual(["y"]);
  });

  it("a late touch from an ended MCP session abandons an open, unowned harness session", () => {
    const o = createOwnership();
    o.open("A");
    expect(o.end("A")).toEqual([]);
    expect(o.touch("A", "x")).toBe(true);
    // a session it used to own and gave back on end is unowned too
    o.open("C");
    o.touch("C", "z");
    expect(o.end("C")).toEqual(["z"]);
    expect(o.touch("C", "z")).toBe(true);
  });

  it("a late touch never abandons a session that a live MCP session owns", () => {
    const o = createOwnership();
    o.open("A");
    o.open("B");
    o.touch("B", "x");
    expect(o.end("A")).toEqual([]);
    expect(o.touch("A", "x")).toBe(false);
    expect(o.end("B")).toEqual(["x"]); // still B's to release
  });
});

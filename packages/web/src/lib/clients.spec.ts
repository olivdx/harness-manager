import { describe, expect, it } from "vitest";
import { clientLabel, clientNames } from "./clients";

describe("clientLabel", () => {
  it.each([
    ["claude-code", "Claude Code"],
    // Both names are in Cursor 3.36.
    ["cursor-vscode", "Cursor"],
    ["Cursor", "Cursor"],
    ["codex-mcp-client", "codex-mcp-client"],
    ["claude-code-fork", "claude-code-fork"],
    ["", "Unknown client"],
    [null, "Unknown client"],
  ])("%s -> %s", (name, label) => {
    expect(clientLabel(name)).toBe(label);
  });
});

describe("clientNames", () => {
  it("names each program once", () => {
    expect(
      clientNames([
        { name: "claude-code", version: "2.1.0" },
        { name: "cursor-vscode", version: "1.0.0" },
        { name: "claude-code", version: "2.1.1" },
      ]),
    ).toBe("Claude Code, Cursor");
    expect(clientNames([])).toBe("");
  });
});

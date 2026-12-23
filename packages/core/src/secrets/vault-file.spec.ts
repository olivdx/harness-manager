import { afterEach, describe, expect, it, vi } from "vitest";
import { parseVaultFile } from "./vault-file.js";

function errorOf(text: string): string {
  try {
    parseVaultFile(text);
  } catch (e) {
    // The stack and any cause may be printed too.
    return `${(e as Error).stack} ${String((e as Error).cause ?? "")}`;
  }
  throw new Error("expected parseVaultFile to throw");
}

afterEach(() => vi.restoreAllMocks());

describe("parseVaultFile", () => {
  it("reads the names and values of the secrets map, in file order", () => {
    const text = [
      "version: 1",
      "secrets:",
      "  JIRA_TOKEN: made-up-0001",
      '  GITLAB_TOKEN: "made-up # 0002"',
      '  PIN: "007"',
      "  PEM: |",
      "    made-up-line-1",
      "    made-up-line-2",
      "",
    ].join("\n");
    expect(parseVaultFile(text)).toEqual([
      { name: "JIRA_TOKEN", value: "made-up-0001" },
      { name: "GITLAB_TOKEN", value: "made-up # 0002" },
      { name: "PIN", value: "007" },
      { name: "PEM", value: "made-up-line-1\nmade-up-line-2\n" },
    ]);
  });

  it("accepts Windows line breaks, a byte order mark and an empty map", () => {
    expect(parseVaultFile("\uFEFFsecrets:\r\n  A: made-up-0001\r\n")).toEqual([{ name: "A", value: "made-up-0001" }]);
    expect(parseVaultFile("secrets: {}")).toEqual([]);
  });

  it.each([
    ["an empty file", ""],
    ["no secrets map", "OTHER: made-up-0001"],
    ["a list", "secrets:\n  - made-up-0001"],
    ["text", "secrets: made-up-0001"],
    ["a top-level list", "- made-up-0001"],
  ])("refuses %s without quoting it", (_what, text) => {
    const message = errorOf(text);
    expect(message).toMatch(/"secrets:"/);
    expect(message).not.toContain("made-up");
  });

  it.each([
    ["an unclosed quote", 'secrets:\n  A: "made-up-0001\n'],
    ["a value with a colon", "secrets:\n  A: made-up: 0001\n"],
    ["an unknown alias", "secrets:\n  A: *made-up-0001\n"],
    ["an unknown tag", "secrets:\n  A: !made-up-0001\n"],
    ["a duplicate name", "secrets:\n  A: made-up-0001\n  A: made-up-0002\n"],
    ["a second document", "secrets:\n  A: made-up-0001\n---\nmade-up-0002\n"],
  ])("refuses %s without quoting it or printing a warning", (_what, text) => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const message = errorOf(text);
    expect(message).toMatch(/not valid YAML/);
    expect(message).not.toContain("made-up");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["12345678901234567890", "0123456", "1e10", "true", "null", "", "{ made-up: 1 }", "[made-up]"])(
    "refuses the value %j, naming its key only",
    (value) => {
      const message = errorOf(`secrets:\n  FINE: made-up-0001\n  BROKEN: ${value}\n`);
      expect(message).toMatch(/BROKEN/);
      expect(message).not.toMatch(/FINE|made-up/);
      if (value) expect(message.split("\n")[0]).not.toContain(value);
    },
  );
});

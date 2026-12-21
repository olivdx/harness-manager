import { describe, it, expect } from "vitest";
import { stripAnsi } from "./ansi";

describe("stripAnsi", () => {
  it.each([
    ["colour on and off", "\u001b[31mFAIL\u001b[0m", "FAIL"],
    ["several parameters", "\u001b[1;32m✓\u001b[22m\u001b[39m 3 passed", "✓ 3 passed"],
    ["cursor and erase codes", "\u001b[2K\u001b[1Gdone", "done"],
    ["an OSC hyperlink", "\u001b]8;;https://example.test\u0007docs\u001b]8;;\u0007", "docs"],
    ["an OSC ended by ESC \\", "\u001b]0;title\u001b\\text", "text"],
    ["plain text with newlines", "line 1\nline 2\n", "line 1\nline 2\n"],
  ])("removes %s", (_name, input, expected) => {
    expect(stripAnsi(input)).toBe(expected);
  });
});

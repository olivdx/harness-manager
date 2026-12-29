import { describe, it, expect } from "vitest";
import { diffText, duration, folderName, progressText, relativeTime, shortSha } from "./format";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("relativeTime", () => {
  it.each([
    ["just now under 10 seconds", ago(4_000), "just now"],
    ["a time in the future as just now", ago(-30_000), "just now"],
    ["seconds", ago(42_000), "42s ago"],
    ["minutes", ago(5 * 60_000 + 59_000), "5m ago"],
    ["hours", ago(3 * 3_600_000 + 10 * 60_000), "3h ago"],
    ["days", ago(2 * 86_400_000 + 3_600_000), "2d ago"],
    ["an unparseable date as a dash", "not a date", "—"],
  ])("shows %s", (_name, iso, expected) => {
    expect(relativeTime(iso, NOW)).toBe(expected);
  });

  it("accepts a Date for now", () => {
    expect(relativeTime(ago(90_000), new Date(NOW))).toBe("1m ago");
  });
});

describe("duration", () => {
  it.each([
    [850, "850ms"],
    [4_230, "4.2s"],
    [42_900, "42s"],
    [125_000, "2m 05s"],
    [3_780_000, "1h 03m"],
    [null, "—"],
    [-5, "—"],
  ])("%s ms → %s", (ms, expected) => {
    expect(duration(ms)).toBe(expected);
  });
});

describe("diffText", () => {
  it.each([
    [{ files: 3, insertions: 12, deletions: 3 }, "+12 −3"],
    [{ files: 0, insertions: 0, deletions: 0 }, "+0 −0"],
    [null, "—"],
  ])("%j → %s", (stat, expected) => {
    expect(diffText(stat)).toBe(expected);
  });

  it("uses the minus sign U+2212, not a hyphen", () => {
    expect(diffText({ files: 1, insertions: 1, deletions: 2 })).toContain("\u2212");
    expect(diffText({ files: 1, insertions: 1, deletions: 2 })).not.toContain("-");
  });
});

describe("progressText", () => {
  it.each([
    [{ commits: 3, files: 12, changedAt: ago(42_000) }, "3 commits · 12 files · changed 42s ago"],
    [{ commits: 1, files: 1, changedAt: ago(1_000) }, "1 commit · 1 file · changed just now"],
    [{ commits: 0, files: 2, changedAt: null }, "0 commits · 2 files"],
    [{ commits: 0, files: 0, changedAt: null }, "No changes yet"],
  ])("%j → %s", (progress, expected) => {
    expect(progressText(progress, NOW)).toBe(expected);
  });
});

describe("shortSha", () => {
  it.each([
    ["0123456789abcdef0123456789abcdef01234567", "0123456"],
    ["abc", "abc"],
  ])("%s → %s", (sha, expected) => {
    expect(shortSha(sha)).toBe(expected);
  });
});

describe("folderName", () => {
  it.each([
    ["D:/work/alpha-wt/login", "login"],
    ["C:\\work\\alpha-wt\\signup\\", "signup"],
    ["/home/dev/repo/", "repo"],
    ["repo", "repo"],
  ])("%s → %s", (path, expected) => {
    expect(folderName(path)).toBe(expected);
  });
});

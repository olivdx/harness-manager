import { describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import { githubRemote, parseGithubUrl, splitRef } from "./url.js";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof HarnessError) return e.code;
    throw e;
  }
  return "NO_ERROR";
}

describe("parseGithubUrl", () => {
  it("splits a tree URL into owner, repo and the segments after /tree/", () => {
    expect(parseGithubUrl("https://github.com/obra/superpowers/tree/main/skills")).toEqual({
      owner: "obra",
      repo: "superpowers",
      tail: ["main", "skills"],
    });
  });

  it("accepts a bare repo URL, with or without .git and a trailing slash", () => {
    const want = { owner: "anthropics", repo: "skills", tail: [] };
    expect(parseGithubUrl("https://github.com/anthropics/skills")).toEqual(want);
    expect(parseGithubUrl("https://github.com/anthropics/skills.git/")).toEqual(want);
  });

  it("drops the query and fragment and keeps slashes inside the ref", () => {
    expect(parseGithubUrl("https://github.com/o/r/tree/feat/x/skills?tab=1#top").tail).toEqual(["feat", "x", "skills"]);
  });

  it.each([
    "http://github.com/o/r",
    "https://gitlab.com/o/r",
    "https://github.com/o",
    "https://github.com/o/r/blob/main/SKILL.md",
    "not a url",
    "https://github.com/o/r/tree/main/../x",
    "https://github.com/o/r/tree",
  ])("rejects %s", (url) => {
    expect(codeOf(() => parseGithubUrl(url))).toBe("VALIDATION");
  });
});

describe("splitRef", () => {
  it("takes the longest prefix of the tail that is a ref; the rest is the path", () => {
    expect(splitRef(["feat", "x", "skills"], ["main", "feat/x"])).toEqual({ ref: "feat/x", path: "skills" });
    expect(splitRef(["main"], ["main"])).toEqual({ ref: "main", path: "" });
    expect(splitRef(["main", "a", "b"], ["main", "main/a"])).toEqual({ ref: "main/a", path: "b" });
  });

  it("rejects a tail that starts with no known ref", () => {
    expect(codeOf(() => splitRef(["nope"], ["main"]))).toBe("VALIDATION");
  });
});

describe("githubRemote", () => {
  it("builds the https clone URL", () => {
    expect(githubRemote("obra", "superpowers")).toBe("https://github.com/obra/superpowers.git");
  });
});

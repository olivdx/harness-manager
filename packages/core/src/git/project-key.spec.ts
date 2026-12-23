import { describe, expect, it } from "vitest";
import { pathProjectKey, remoteProjectKey } from "./project-key.js";

const KEY_CASES: Array<[string | null, string | null]> = [
  ["https://gitlab.meeyproject.com/blockchain/meyfi-service.git", "gitlab.meeyproject.com/blockchain/meyfi-service"],
  ["git@gitlab.meeyproject.com:blockchain/meyfi_be.git", "gitlab.meeyproject.com/blockchain/meyfi_be"],
  ["ssh://git@gitlab.meeyproject.com:2222/blockchain/meyfi_be.git", "gitlab.meeyproject.com/blockchain/meyfi_be"],
  ["https://user:p@ss@GitHub.com/Org/Repo.git/", "github.com/org/repo"],
  ["https://github.com/org/repo", "github.com/org/repo"],
  ["D:\\x\\repo", null],
  ["D:/x/repo", null],
  ["/srv/git/repo.git", null],
  ["file:///srv/git/repo.git", null],
  ["", null],
  [null, null],
];

describe("remoteProjectKey", () => {
  it.each(KEY_CASES)("%s -> %s", (url, key) => {
    expect(remoteProjectKey(url)).toBe(key);
  });
});

describe("pathProjectKey", () => {
  it("prefixes the main checkout path", () => {
    expect(pathProjectKey("d:/x/repo")).toBe("path:d:/x/repo");
  });
});

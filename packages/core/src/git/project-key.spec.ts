import { describe, expect, it } from "vitest";
import { KEY_CASES } from "../testing/key-cases.js";
import { pathProjectKey, remoteProjectKey } from "./project-key.js";

describe("remoteProjectKey", () => {
  it.each(KEY_CASES)("%s -> %s", (url, key) => {
    expect(remoteProjectKey(url)).toBe(key);
  });
});

describe("pathProjectKey", () => {
  it("prefixes the machine and its main checkout path", () => {
    expect(pathProjectKey("local", "d:/x/repo")).toBe("path:local:d:/x/repo");
  });
});

import os from "node:os";
import { describe, expect, it } from "vitest";
import { readConfig } from "./config.js";

const KEY = "hm_abcDEF-123_x";

describe("readConfig", () => {
  it("needs only a key", () => {
    expect(readConfig({ HARNESS_KEY: KEY })).toEqual({
      url: "http://127.0.0.1:4000",
      key: KEY,
      maxParallelRuns: Math.max(1, Math.floor(os.availableParallelism() / 2)),
    });
  });

  it("trims a pasted key and a URL, and drops the URL's last slash", () => {
    expect(readConfig({ HARNESS_KEY: ` ${KEY}\r\n`, HARNESS_CENTRE_URL: " https://centre.example:8443/ " })).toMatchObject({
      url: "https://centre.example:8443",
      key: KEY,
    });
  });

  it.each([
    ["6", 6],
    [" 3 ", 3],
  ])("takes %j parallel runs", (raw, want) => {
    expect(readConfig({ HARNESS_KEY: KEY, HARNESS_MAX_PARALLEL_RUNS: raw }).maxParallelRuns).toBe(want);
  });

  it.each(["", "0", "-1", "2.5", "many"])("falls back to half the CPUs for %j parallel runs", (raw) => {
    expect(readConfig({ HARNESS_KEY: KEY, HARNESS_MAX_PARALLEL_RUNS: raw }).maxParallelRuns).toBe(
      Math.max(1, Math.floor(os.availableParallelism() / 2)),
    );
  });

  it.each([undefined, "", "  \n"])("without a key (%j) names the Machines page", (key) => {
    expect(() => readConfig({ HARNESS_KEY: key })).toThrow(/HARNESS_KEY.*Machines page/s);
  });

  it("refuses a key that cannot be sent, without showing it", () => {
    const err = (() => {
      try {
        readConfig({ HARNESS_KEY: "hm_one\nhm_two" });
      } catch (e) {
        return String(e);
      }
    })();
    expect(err).toContain("HARNESS_KEY");
    expect(err).not.toMatch(/hm_/);
  });

  it.each(["centre:4000", "ftp://centre", "not a url", "http://me:pw@centre"])("refuses the URL %j", (url) => {
    expect(() => readConfig({ HARNESS_KEY: KEY, HARNESS_CENTRE_URL: url })).toThrow(/HARNESS_CENTRE_URL/);
    expect(() => readConfig({ HARNESS_KEY: KEY, HARNESS_CENTRE_URL: url })).not.toThrow(/pw/);
  });
});

import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCache } from "./cache.js";

const URL = "http://127.0.0.1:4000";
/** The first 16 hex digits of the SHA-256 of URL. */
const FILE = "52791ec32ba4e0ef.json";
const SNAPSHOT = {
  instructions: "Quy tắc",
  tools: [{ name: "a", inputSchema: { type: "object" }, "x-new": 1 }],
  prompts: [{ name: "p" }],
};

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "hm-plug-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));
const dir = () => path.join(home, ".harness", "plug");

describe("cache", () => {
  it("keeps what the centre sent, in one file per centre", async () => {
    const cache = createCache(URL, home);
    expect(await cache.load()).toBeUndefined();
    await cache.save(SNAPSHOT);
    expect(await readdir(dir())).toEqual([FILE]);
    expect(await createCache(URL, home).load()).toEqual(SNAPSHOT);
    expect(await createCache("http://127.0.0.1:4001", home).load()).toBeUndefined();
  });

  it.each(["", "{", "null", '{"instructions":"x","tools":{},"prompts":[]}', '{"tools":[{"no":"name"}],"prompts":[]}'])(
    "counts the file %j as none, and replaces it",
    async (text) => {
      const cache = createCache(URL, home);
      await cache.save(SNAPSHOT);
      await writeFile(path.join(dir(), FILE), text);
      expect(await cache.load()).toBeUndefined();
      await cache.save(SNAPSHOT);
      expect(await cache.load()).toEqual(SNAPSHOT);
    },
  );
});

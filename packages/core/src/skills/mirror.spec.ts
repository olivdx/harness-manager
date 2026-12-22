import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import { SkillMirror } from "./mirror.js";

let root: string;
let mirror: SkillMirror;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "hm-mirror-"));
  mirror = new SkillMirror(root);
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const file = (p: string, content: string | Buffer) => ({ path: p, content: Buffer.from(content) });

describe("SkillMirror", () => {
  it("places a skill at <root>/<source>/<skill>", () => {
    expect(mirror.dirFor("kit", "alpha")).toBe(path.join(root, "kit", "alpha"));
  });

  it("rejects source or skill names that would leave the root", () => {
    for (const [s, k] of [["a/b", "x"], ["a", "x\\y"], ["a", ".."], ["..", "x"], ["", "x"]] as const) {
      expect(() => mirror.dirFor(s, k)).toThrow(HarnessError);
    }
  });

  it("replaces the whole folder on a second write", async () => {
    const bin = Buffer.from([0x00, 0xff, 0x0d, 0x0a]);
    await mirror.write("kit", "alpha", [file("SKILL.md", "one"), file("old.txt", "old"), file("scripts/a.bin", bin)]);
    const dir = mirror.dirFor("kit", "alpha");
    expect((await fs.readFile(path.join(dir, "scripts/a.bin"))).equals(bin)).toBe(true);

    await mirror.write("kit", "alpha", [file("SKILL.md", "two"), file("new.txt", "new")]);
    expect(await fs.readFile(path.join(dir, "SKILL.md"), "utf8")).toBe("two");
    expect((await fs.readdir(dir)).sort()).toEqual(["SKILL.md", "new.txt"]);
    expect(await fs.readdir(path.join(root, "kit"))).toEqual(["alpha"]);
  });

  it("refuses a file path that escapes the skill folder", async () => {
    await expect(mirror.write("kit", "evil", [file("../x.txt", "x")])).rejects.toThrow(HarnessError);
    await expect(fs.stat(path.join(root, "kit", "x.txt"))).rejects.toThrow();
  });

  it("removes a skill folder, and removing a missing one is fine", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "x")]);
    await mirror.remove("kit", "alpha");
    await expect(fs.stat(mirror.dirFor("kit", "alpha"))).rejects.toThrow();
    await expect(mirror.remove("kit", "alpha")).resolves.toBeUndefined();
  });
});

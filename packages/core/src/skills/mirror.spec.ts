import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    await mirror.write("kit", "alpha", [file("SKILL.md", "one"), file("old.txt", "old"), file("scripts/a.bin", bin)], "t1");
    const dir = mirror.dirFor("kit", "alpha");
    expect((await fs.readFile(path.join(dir, "scripts/a.bin"))).equals(bin)).toBe(true);

    await mirror.write("kit", "alpha", [file("SKILL.md", "two"), file("new.txt", "new")], "t2");
    expect(await fs.readFile(path.join(dir, "SKILL.md"), "utf8")).toBe("two");
    expect((await fs.readdir(dir)).sort()).toEqual(["SKILL.md", "new.txt"]);
    expect(await fs.readdir(path.join(root, "kit"))).toEqual(["alpha"]);
  });

  it("refuses a file path that escapes the skill folder", async () => {
    await expect(mirror.write("kit", "evil", [file("../x.txt", "x")], "t")).rejects.toThrow(HarnessError);
    await expect(fs.stat(path.join(root, "kit", "x.txt"))).rejects.toThrow();
  });

  it("removes a skill folder, and removing a missing one is fine", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "x")], "t");
    await mirror.remove("kit", "alpha");
    await expect(fs.stat(mirror.dirFor("kit", "alpha"))).rejects.toThrow();
    await expect(mirror.remove("kit", "alpha")).resolves.toBeUndefined();
  });

  it("records the tree SHA outside the skill folder and forgets it on remove", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "x")], "tree-1");
    expect(await mirror.treeOf("kit", "alpha")).toBe("tree-1");
    expect(await fs.readdir(mirror.dirFor("kit", "alpha"))).toEqual(["SKILL.md"]);
    expect(await fs.readdir(path.join(root, "kit"))).toEqual(["alpha"]);
    await mirror.remove("kit", "alpha");
    expect(await mirror.treeOf("kit", "alpha")).toBeNull();
  });

  it("a removal that stops half way leaves the skill listed, with a tree that no skill has", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "x")], "tree-1");
    const rm = vi.spyOn(fs, "rm").mockRejectedValueOnce(Object.assign(new Error("EBUSY"), { code: "EBUSY" }));
    await expect(mirror.remove("kit", "alpha")).rejects.toThrow("EBUSY");
    rm.mockRestore();
    const trees = await mirror.trees();
    expect(Object.keys(trees)).toEqual(["kit:alpha"]);
    expect(trees["kit:alpha"]).not.toBe("tree-1");
    await mirror.remove("kit", "alpha");
    expect(await mirror.trees()).toEqual({});
  });

  it("knows no tree for a folder deleted by hand", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "x")], "tree-1");
    await fs.rm(mirror.dirFor("kit", "alpha"), { recursive: true });
    expect(await mirror.treeOf("kit", "alpha")).toBeNull();
  });

  it("waits out a process that briefly works inside the folder (Windows locks it)", async () => {
    await mirror.write("kit", "alpha", [file("SKILL.md", "one")], "t1");
    const dir = mirror.dirFor("kit", "alpha");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], { cwd: dir, stdio: "ignore" });
    const exited = once(child, "exit");
    await once(child, "spawn");
    // The child takes hold of its working folder while it starts up, a little after "spawn".
    await new Promise((r) => setTimeout(r, 300));
    try {
      await mirror.write("kit", "alpha", [file("SKILL.md", "two")], "t2");
      expect(await fs.readFile(path.join(dir, "SKILL.md"), "utf8")).toBe("two");
      expect(await mirror.treeOf("kit", "alpha")).toBe("t2");
    } finally {
      child.kill();
      await exited;
    }
  });
});

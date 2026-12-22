import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSkillFrontmatter, readSkillFiles, scanSkills } from "./scan.js";

const dirs: string[] = [];
const stubTree = async (rel: string) => `t:${rel}`;

async function tree(files: Record<string, string | Buffer>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skills-"));
  dirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  return root;
}

const skillMd = (front: string, body = "# Body\n") => `---\n${front}\n---\n${body}`;

afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

describe("parseSkillFrontmatter", () => {
  it("reads name and a quoted description containing a colon", () => {
    expect(parseSkillFrontmatter('---\nname: brainstorming\ndescription: "You MUST: use this"\n---\n# B\n')).toEqual({
      name: "brainstorming",
      description: "You MUST: use this",
    });
  });

  it("returns null without a front matter block", () => {
    expect(parseSkillFrontmatter("# no front matter\n")).toBeNull();
  });

  it("accepts CRLF line endings and ignores extra keys", () => {
    expect(parseSkillFrontmatter("---\r\nname: pdf\r\ndescription: PDFs\r\nlicense: x\r\n---\r\nbody")).toEqual({
      name: "pdf",
      description: "PDFs",
    });
  });
});

describe("scanSkills", () => {
  it("lists valid skills one level below the path and warns about broken ones", async () => {
    const alpha = skillMd("name: a\ndescription: Alpha skill");
    const root = await tree({
      "skills/a/SKILL.md": alpha,
      "skills/a/scripts/run.sh": "echo hi\n",
      "skills/b/SKILL.md": skillMd("name: b"),
      "skills/c/readme.md": "not a skill",
      "skills/d/SKILL.md": skillMd("name: a\ndescription: Duplicate"),
      "skills/e/nested/SKILL.md": skillMd("name: e\ndescription: too deep"),
    });

    const { entries, warnings } = await scanSkills(root, "skills", stubTree);

    expect(entries).toHaveLength(1);
    const a = entries[0]!;
    expect(a).toMatchObject({ dir: "a", name: "a", description: "Alpha skill", treeSha: "t:skills/a", tooLarge: false });
    expect(a.body).toBe(alpha);
    expect(a.files).toEqual([
      { path: "SKILL.md", size: Buffer.byteLength(alpha) },
      { path: "scripts/run.sh", size: 8 },
    ]);
    expect(a.totalSize).toBe(Buffer.byteLength(alpha) + 8);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({ dir: "b" });
    expect(warnings[0]!.reason).toMatch(/description/);
    expect(warnings[1]).toMatchObject({ dir: "d" });
    expect(warnings[1]!.reason).toMatch(/duplicate/);
  });

  it("treats a path that itself holds SKILL.md as a one-skill source", async () => {
    const root = await tree({ "only/SKILL.md": skillMd("name: solo\ndescription: One"), "only/x.md": "x" });
    const { entries } = await scanSkills(root, "only", stubTree);
    expect(entries.map((e) => [e.dir, e.name, e.treeSha])).toEqual([["", "solo", "t:only"]]);
  });

  it("scans the repo root when the path is empty", async () => {
    const root = await tree({ "k/SKILL.md": skillMd("name: k\ndescription: K") });
    const { entries } = await scanSkills(root, "", stubTree);
    expect(entries.map((e) => [e.dir, e.treeSha])).toEqual([["k", "t:k"]]);
  });

  it("falls back to the folder name when the name is missing or invalid, and warns when both are invalid", async () => {
    const root = await tree({
      "s/no-name/SKILL.md": skillMd("description: N"),
      "s/bad-name/SKILL.md": skillMd("name: Bad Name!\ndescription: B"),
      "s/bad folder!/SKILL.md": skillMd("name: also bad!\ndescription: C"),
    });
    const { entries, warnings } = await scanSkills(root, "s", stubTree);
    expect(entries.map((e) => e.name).sort()).toEqual(["bad-name", "no-name"]);
    expect(warnings.map((w) => w.dir)).toEqual(["bad folder!"]);
  });

  it("marks a skill too large when one file or the total exceeds the limits", async () => {
    const root = await tree({
      "s/big/SKILL.md": skillMd("name: big\ndescription: B"),
      "s/big/blob.bin": Buffer.alloc(11),
    });
    const small = await scanSkills(root, "s", stubTree, { fileMax: 10, totalMax: 1000 });
    expect(small.entries[0]!.tooLarge).toBe(true);
    const roomy = await scanSkills(root, "s", stubTree, { fileMax: 1000, totalMax: 1000 });
    expect(roomy.entries[0]!.tooLarge).toBe(false);
    const total = await scanSkills(root, "s", stubTree, { fileMax: 1000, totalMax: 20 });
    expect(total.entries[0]!.tooLarge).toBe(true);
  });
});

describe("readSkillFiles", () => {
  it("skips .git in a one-skill source at the repo root", async () => {
    const root = await tree({
      "SKILL.md": skillMd("name: solo\ndescription: Solo"),
      "run.sh": "echo\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      ".git/objects/ab/cdef": "x",
    });
    const { entries } = await scanSkills(root, "", stubTree);
    expect(entries.map((e) => e.files.map((f) => f.path))).toEqual([["SKILL.md", "run.sh"]]);
    expect((await readSkillFiles(root, "")).map((f) => f.path)).toEqual(["SKILL.md", "run.sh"]);
  });

  it("returns every file byte-exact, sorted by POSIX path", async () => {
    const bin = Buffer.from([0x00, 0xff, 0x0d, 0x0a]);
    const root = await tree({ "s/a/z.bin": bin, "s/a/SKILL.md": "x", "s/a/sub/b.txt": "b" });
    const files = await readSkillFiles(root, "s/a");
    expect(files.map((f) => f.path)).toEqual(["SKILL.md", "sub/b.txt", "z.bin"]);
    expect(files[2]!.content.equals(bin)).toBe(true);
  });
});

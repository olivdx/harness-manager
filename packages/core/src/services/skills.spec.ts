import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HarnessError } from "../errors.js";
import type { HarnessDeps } from "../harness.js";
import { localMachine, type Machine } from "../machine/index.js";
import { GitSkillFetcher } from "../skills/fetcher.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import { SkillService } from "./skills.js";

let db: TestDb;
let skillsDir: string;
let svc: SkillService;
let local: Machine;
const fixtures: GitFixture[] = [];
const remotes = new Map<string, string>();
const fetcher = new GitSkillFetcher({
  remoteUrl: (owner, repo) =>
    remotes.get(`${owner}/${repo}`) ?? pathToFileURL(path.join(os.tmpdir(), `hm-missing-${owner}-${repo}`)).href,
  timeoutMs: 20_000,
});

const FONT = Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x0d, 0x0a]);
const md = (name: string, description: string, body = "# Body\n") => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const ALPHA = md("alpha", "Alpha skill", "# Alpha\n");
const BETA = md("beta", "Beta skill");

const machineAt = (skillsDir: string) => localMachine({ maxParallelRuns: 2, skillsDir });

/** A machine whose next `failWrites` skill writes fail, like a folder locked by another process. */
function flakyMachine(skillsDir: string): Machine & { failWrites: number } {
  const real = machineAt(skillsDir);
  const flaky = {
    ...real,
    failWrites: 0,
    ops: {
      ...real.ops,
      writeSkill: async (...args: Parameters<Machine["ops"]["writeSkill"]>) => {
        if (flaky.failWrites > 0) {
          flaky.failWrites--;
          throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
        }
        return real.ops.writeSkill(...args);
      },
    },
  };
  return flaky;
}

function deps(): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, now: () => new Date() };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HarnessError) return e.code;
    throw e;
  }
  return "NO_ERROR";
}

async function writeRaw(f: GitFixture, rel: string, content: Buffer | null, message: string): Promise<void> {
  const target = path.join(f.dir, rel);
  if (content === null) {
    await f.git(["rm", "-r", "-q", "--", rel]);
  } else {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
    await f.git(["add", "--", rel]);
  }
  await f.git(["commit", "-q", "-m", message]);
}

/** A fixture repo acme/<repo> with skills alpha (text, script, binary) and beta, added as source <repo>. */
async function kit(repo: string, service: SkillService = svc) {
  const f = await createGitRepo();
  fixtures.push(f);
  await f.commit(
    {
      "skills/alpha/SKILL.md": ALPHA,
      "skills/alpha/scripts/run.sh": "echo alpha\n",
      "skills/alpha/old.txt": "old\n",
      "skills/beta/SKILL.md": BETA,
    },
    "skills",
  );
  await writeRaw(f, "skills/alpha/font.bin", FONT, "font");
  remotes.set(`acme/${repo}`, pathToFileURL(f.dir).href);
  const src = await service.addSource({ url: `https://github.com/acme/${repo}` });
  return { f, src };
}

beforeAll(async () => {
  db = await createTestDb();
  skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skills-dir-"));
  local = machineAt(skillsDir);
  svc = new SkillService(deps(), fetcher, local);
}, 120_000);

afterAll(async () => {
  for (const f of fixtures) await f.dispose();
  await fs.rm(skillsDir, { recursive: true, force: true });
  await db.dispose();
});

describe("sources", () => {
  it("starts with the two seeded sources and no catalog", async () => {
    const seeded = (await svc.listSources()).filter((s) => ["superpowers", "anthropic"].includes(s.name));
    expect(seeded.map((s) => [s.name, s.owner, s.repo, s.ref, s.path, s.catalogCommit, s.entries])).toEqual([
      ["anthropic", "anthropics", "skills", "main", "skills", null, []],
      ["superpowers", "obra", "superpowers", "main", "skills", null, []],
    ]);
  });

  it("adds a source from a repo link and reads its catalog", async () => {
    const { f, src } = await kit("kit-add");
    expect(src).toMatchObject({ name: "kit-add", owner: "acme", repo: "kit-add", ref: "main", path: "skills" });
    expect(src.url).toBe("https://github.com/acme/kit-add/tree/main/skills");
    expect(src.catalogCommit).toBe(await f.git(["rev-parse", "HEAD"]));
    expect(src.fetchedAt).toBeInstanceOf(Date);
    expect(src.entries.map((e) => [e.dir, e.name, e.description, e.installed])).toEqual([
      ["alpha", "alpha", "Alpha skill", null],
      ["beta", "beta", "Beta skill", null],
    ]);
    expect(src.entries[0]).not.toHaveProperty("body");
    expect(src.warnings).toEqual([]);
  });

  it("refuses a taken name, a bad name and an unreachable repo, storing nothing", async () => {
    await kit("kit-dup");
    const before = (await svc.listSources()).length;
    expect(await codeOf(svc.addSource({ url: "https://github.com/acme/kit-dup" }))).toBe("INVALID_STATE");
    expect(await codeOf(svc.addSource({ url: "https://github.com/acme/kit-dup", name: "Bad!" }))).toBe("VALIDATION");
    expect(await codeOf(svc.addSource({ url: "https://github.com/acme/nowhere" }))).toBe("SOURCE_UNAVAILABLE");
    expect(await codeOf(svc.addSource({ url: "https://gitlab.com/acme/x" }))).toBe("VALIDATION");
    expect((await svc.listSources()).length).toBe(before);
  });

  it("uses the repo root when the repo has no skills folder, and a given name", async () => {
    const f = await createGitRepo();
    fixtures.push(f);
    await f.commit({ "solo/SKILL.md": md("solo", "Solo") }, "solo");
    remotes.set("acme/rooted", pathToFileURL(f.dir).href);
    const src = await svc.addSource({ url: "https://github.com/acme/rooted", name: "my-root" });
    expect(src).toMatchObject({ name: "my-root", path: "", url: "https://github.com/acme/rooted/tree/main" });
    expect(src.entries.map((e) => e.dir)).toEqual(["solo"]);
  });

  it("never lists or installs .git files from a repo whose root holds SKILL.md", async () => {
    const f = await createGitRepo();
    fixtures.push(f);
    await f.commit({ "SKILL.md": md("lone", "Lone skill"), "notes.txt": "n\n" }, "lone");
    remotes.set("acme/lone", pathToFileURL(f.dir).href);
    const src = await svc.addSource({ url: "https://github.com/acme/lone" });
    expect(src.entries.map((e) => [e.dir, e.name])).toEqual([["", "lone"]]);
    expect(src.entries[0]!.files.map((x) => x.path)).toEqual(["README.md", "SKILL.md", "notes.txt"]);

    await svc.install({ sourceId: src.id, dir: "", catalogCommit: src.catalogCommit! });
    const paths = (await db.prisma.skillFile.findMany({ where: { skill: { key: "lone:lone" } } })).map((r) => r.path).sort();
    expect(paths).toEqual(["README.md", "SKILL.md", "notes.txt"]);
  });

  it("returns one catalog entry with its body", async () => {
    const { src } = await kit("kit-entry");
    const entry = await svc.catalogEntry(src.id, "alpha");
    expect(entry.body).toBe(ALPHA);
    expect(entry.installed).toBeNull();
    expect(await codeOf(svc.catalogEntry(src.id, "nope"))).toBe("NOT_FOUND");
  });
});

describe("install", () => {
  it("stores binary files byte-exact", async () => {
    const { src } = await kit("kit-bin");
    const installed = await svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
    expect(installed).toMatchObject({ key: "kit-bin:alpha", name: "alpha", sourceName: "kit-bin", updateAvailable: false });

    const row = await db.prisma.skillFile.findFirstOrThrow({ where: { skill: { key: "kit-bin:alpha" }, path: "font.bin" } });
    expect(Buffer.from(row.content).equals(FONT)).toBe(true);
    expect(row.isText).toBe(false);
    const onDisk = await fs.readFile(path.join(skillsDir, "kit-bin", "alpha", "font.bin"));
    expect(onDisk.equals(FONT)).toBe(true);

    const view = (await svc.listSources()).find((s) => s.id === src.id)!;
    expect(view.entries.find((e) => e.dir === "alpha")!.installed).toMatchObject({ key: "kit-bin:alpha", updateAvailable: false });
  });

  it("refuses a catalog commit that is not the stored one", async () => {
    const { src } = await kit("kit-stale");
    expect(await codeOf(svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: "0".repeat(40) }))).toBe("INVALID_STATE");
    expect((await svc.listInstalled()).map((s) => s.key)).not.toContain("kit-stale:alpha");
  });

  it("refuses a skill whose tree changed upstream", async () => {
    const { f, src } = await kit("kit-moved");
    await writeRaw(f, "skills/alpha/SKILL.md", Buffer.from(md("alpha", "Changed")), "change alpha");
    expect(await codeOf(svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! }))).toBe("INVALID_STATE");
    expect((await svc.listInstalled()).map((s) => s.key)).not.toContain("kit-moved:alpha");

    const beta = await svc.install({ sourceId: src.id, dir: "beta", catalogCommit: src.catalogCommit! });
    expect(beta.key).toBe("kit-moved:beta");
  });

  it("refuses a too-large skill; install all skips it", async () => {
    const betaTotal = Buffer.byteLength(BETA);
    const small = new SkillService(deps(), fetcher, machineAt(skillsDir), { fileMax: 10_000, totalMax: betaTotal + 5 });
    const { src } = await kit("kit-big", small);
    expect(src.entries.map((e) => [e.dir, e.tooLarge])).toEqual([
      ["alpha", true],
      ["beta", false],
    ]);
    expect(await codeOf(small.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! }))).toBe("VALIDATION");
    const all = await small.installAll({ sourceId: src.id, catalogCommit: src.catalogCommit! });
    expect(all.map((s) => s.key)).toEqual(["kit-big:beta"]);
  });

  it("install all installs every installable skill", async () => {
    const { src } = await kit("kit-all");
    const all = await svc.installAll({ sourceId: src.id, catalogCommit: src.catalogCommit! });
    expect(all.map((s) => s.key)).toEqual(["kit-all:alpha", "kit-all:beta"]);
  });
});

describe("update and removal", () => {
  it("shows an update after a refresh and replaces the files on update", async () => {
    const { f, src } = await kit("kit-up");
    await svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
    await writeRaw(f, "skills/alpha/old.txt", null, "drop old");
    await writeRaw(f, "skills/alpha/SKILL.md", Buffer.from(md("alpha", "Alpha v2")), "alpha v2");

    const refreshed = await svc.refreshSource(src.id);
    expect(refreshed.catalogCommit).toBe(await f.git(["rev-parse", "HEAD"]));
    expect((await svc.listInstalled()).find((s) => s.key === "kit-up:alpha")!.updateAvailable).toBe(true);

    const updated = await svc.update({ key: "kit-up:alpha", catalogCommit: refreshed.catalogCommit! });
    expect(updated).toMatchObject({ description: "Alpha v2", updateAvailable: false });
    const paths = (await db.prisma.skillFile.findMany({ where: { skill: { key: "kit-up:alpha" } } })).map((r) => r.path).sort();
    expect(paths).toEqual(["SKILL.md", "font.bin", "scripts/run.sh"]);
    await expect(fs.stat(path.join(skillsDir, "kit-up", "alpha", "old.txt"))).rejects.toThrow();
  });

  it("keeps a skill that disappeared upstream, marked gone", async () => {
    const { f, src } = await kit("kit-gone");
    await svc.install({ sourceId: src.id, dir: "beta", catalogCommit: src.catalogCommit! });
    await writeRaw(f, "skills/beta", null, "drop beta");
    const refreshed = await svc.refreshSource(src.id);
    const beta = (await svc.listInstalled()).find((s) => s.key === "kit-gone:beta")!;
    expect(beta).toMatchObject({ goneUpstream: true, updateAvailable: false });
    expect(await codeOf(svc.update({ key: "kit-gone:beta", catalogCommit: refreshed.catalogCommit! }))).toBe("INVALID_STATE");
  });

  it("lists a gone skill in its source so it can be uninstalled, and the source removed", async () => {
    const { f, src } = await kit("kit-gone-ui");
    await svc.install({ sourceId: src.id, dir: "beta", catalogCommit: src.catalogCommit! });
    await writeRaw(f, "skills/beta", null, "drop beta");
    const refreshed = await svc.refreshSource(src.id);
    expect(refreshed.entries.map((e) => [e.dir, e.goneUpstream, e.installed?.key ?? null])).toEqual([
      ["alpha", false, null],
      ["beta", true, "kit-gone-ui:beta"],
    ]);
    expect(refreshed.entries[1]).toMatchObject({
      name: "beta",
      description: "Beta skill",
      files: [{ path: "SKILL.md", size: Buffer.byteLength(BETA) }],
      totalSize: Buffer.byteLength(BETA),
      tooLarge: false,
      installed: { updateAvailable: false },
    });
    const listed = (await svc.listSources()).find((s) => s.id === src.id)!;
    expect(listed.entries.map((e) => [e.dir, e.goneUpstream])).toEqual([
      ["alpha", false],
      ["beta", true],
    ]);
    expect(await svc.catalogEntry(src.id, "beta")).toMatchObject({
      dir: "beta",
      body: BETA,
      goneUpstream: true,
      installed: { key: "kit-gone-ui:beta" },
    });

    await svc.uninstall("kit-gone-ui:beta");
    expect((await svc.listSources()).find((s) => s.id === src.id)!.entries.map((e) => e.dir)).toEqual(["alpha"]);
    await svc.removeSource(src.id);
  });

  it("refuses an update whose skill was renamed upstream, keeping one skill", async () => {
    const { f, src } = await kit("kit-ren");
    await svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
    await writeRaw(f, "skills/alpha/SKILL.md", Buffer.from(md("alpha2", "Alpha renamed")), "rename");
    const refreshed = await svc.refreshSource(src.id);
    const err = await svc.update({ key: "kit-ren:alpha", catalogCommit: refreshed.catalogCommit! }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as HarnessError).code).toBe("INVALID_STATE");
    expect((err as HarnessError).error).toContain("alpha2");
    expect((await db.prisma.skill.findMany({ where: { sourceId: src.id } })).map((k) => k.key)).toEqual(["kit-ren:alpha"]);
  });

  it("removes a source only once its skills are uninstalled", async () => {
    const { src } = await kit("kit-rm");
    await svc.installAll({ sourceId: src.id, catalogCommit: src.catalogCommit! });
    expect(await codeOf(svc.removeSource(src.id))).toBe("INVALID_STATE");

    await svc.uninstall("kit-rm:alpha");
    await svc.uninstall("kit-rm:beta");
    expect(await db.prisma.skill.count({ where: { sourceId: src.id } })).toBe(0);
    expect(await db.prisma.skillFile.count({ where: { skill: { sourceId: src.id } } })).toBe(0);
    await expect(fs.stat(path.join(skillsDir, "kit-rm", "alpha"))).rejects.toThrow();
    expect(await codeOf(svc.uninstall("kit-rm:alpha"))).toBe("NOT_FOUND");

    await svc.removeSource(src.id);
    expect((await svc.listSources()).map((s) => s.id)).not.toContain(src.id);
    expect(await codeOf(svc.refreshSource(src.id))).toBe("NOT_FOUND");
  });
});

describe("reading installed skills", () => {
  it("returns a skill with its body, mirror folder and files", async () => {
    const { src } = await kit("kit-get");
    await svc.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
    const skill = await svc.get("kit-get:alpha", local);
    expect(skill).toMatchObject({ key: "kit-get:alpha", body: ALPHA, sourceUrl: "https://github.com/acme/kit-get/tree/main/skills" });
    expect(skill.baseDir).toBe(path.join(skillsDir, "kit-get", "alpha"));
    expect(skill.files.map((x) => [x.path, x.isText])).toEqual([
      ["SKILL.md", true],
      ["font.bin", false],
      ["old.txt", true],
      ["scripts/run.sh", true],
    ]);

    try {
      await svc.get("other:alpha", local);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HarnessError);
      expect((e as HarnessError).code).toBe("NOT_FOUND");
      expect((e as HarnessError).fix).toContain("kit-get:alpha");
    }
  });

  it("reads one file: text, or binary with its path on disk", async () => {
    const text = await svc.file("kit-get:alpha", "scripts/run.sh", local);
    expect(text).toMatchObject({ isText: true, text: "echo alpha\n", size: 11 });
    const bin = await svc.file("kit-get:alpha", "font.bin", local);
    expect(bin).toMatchObject({ isText: false, text: null, size: FONT.length });
    expect(bin.absPath).toBe(path.join(skillsDir, "kit-get", "alpha", "font.bin"));
    expect(await codeOf(svc.file("kit-get:alpha", "nope.txt", local))).toBe("NOT_FOUND");
  });

  it("rebuilds a deleted mirror", async () => {
    await fs.rm(skillsDir, { recursive: true, force: true });
    const installed = await svc.listInstalled();
    expect(installed.length).toBeGreaterThan(0);
    expect(await svc.syncMirror(local)).toEqual({ written: installed.length });
    expect((await fs.readFile(path.join(skillsDir, "kit-get", "alpha", "font.bin"))).equals(FONT)).toBe(true);
    expect(await svc.syncMirror(local)).toEqual({ written: 0 });
  });
});

describe("mirror repair", () => {
  /** Installs alpha, publishes v2 upstream and updates to it while the mirror write fails. */
  async function driftedUpdate(repo: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skills-flaky-"));
    const machine = flakyMachine(dir);
    const service = new SkillService(deps(), fetcher, machine);
    const { f, src } = await kit(repo, service);
    await service.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
    await writeRaw(f, "skills/alpha/SKILL.md", Buffer.from(md("alpha", "Alpha v2")), "alpha v2");
    const refreshed = await service.refreshSource(src.id);
    machine.failWrites = 1;
    const updated = await service.update({ key: `${repo}:alpha`, catalogCommit: refreshed.catalogCommit! });
    return { dir, machine, service, updated, skillMd: path.join(dir, repo, "alpha", "SKILL.md") };
  }

  it("an update whose mirror write fails still succeeds, and get repairs the folder", async () => {
    const { dir, machine, service, updated, skillMd } = await driftedUpdate("kit-flaky");
    try {
      expect(updated.description).toBe("Alpha v2");
      expect(await fs.readFile(skillMd, "utf8")).toContain("Alpha skill");
      await service.get("kit-flaky:alpha", machine);
      expect(await fs.readFile(skillMd, "utf8")).toContain("Alpha v2");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("syncMirror rewrites a folder whose files drifted from the database", async () => {
    const { dir, machine, service, skillMd } = await driftedUpdate("kit-drift");
    try {
      expect((await service.syncMirror(machine)).written).toBeGreaterThan(0);
      expect(await fs.readFile(skillMd, "utf8")).toContain("Alpha v2");
      expect(await service.syncMirror(machine)).toEqual({ written: 0 });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("several machines", () => {
  const exists = (file: string) => fs.stat(file).then(() => true, () => false);
  const never = () => new Promise<never>(() => {});

  /** A service on machine a, with alpha installed, and other machines that are connected while in `connected`. */
  async function machines(repo: string) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skills-many-"));
    fixtures.push({ dispose: () => fs.rm(root, { recursive: true, force: true }) } as GitFixture);
    const connected: Machine[] = [];
    const other = (id: string, ops: Partial<Machine["ops"]> = {}): Machine => {
      const m = machineAt(path.join(root, id));
      return { ...m, id, name: id, ops: { ...m.ops, ...ops } };
    };
    const a = other("local");
    const service = new SkillService(deps(), fetcher, a, undefined, () => connected);
    const { f, src } = await kit(repo, service);
    const install = (dir = "alpha") => service.install({ sourceId: src.id, dir, catalogCommit: src.catalogCommit! });
    await install();
    const key = `${repo}:alpha`;
    const dirOn = (id: string, skill = "alpha") => path.join(root, id, repo, skill);
    return { f, src, service, connected, other, a, install, key, dirOn };
  }

  it("install writes to the local machine only; get writes to the machine that asks and returns its folder", async () => {
    const { service, connected, other, a, key, dirOn } = await machines("many-get");
    const b = other("b");
    connected.push(a, b);
    expect(await exists(dirOn("local"))).toBe(true);
    expect(await exists(dirOn("b"))).toBe(false);
    await fs.rm(dirOn("local"), { recursive: true });

    const skill = await service.get(key, b);
    expect(skill.baseDir).toBe(dirOn("b"));
    expect(skill).not.toHaveProperty("warning");
    expect((await fs.readFile(path.join(dirOn("b"), "font.bin"))).equals(FONT)).toBe(true);
    expect(await exists(dirOn("local"))).toBe(false);
  });

  it("file writes the skill to the machine that asks and returns the path there", async () => {
    const { service, other, key, dirOn } = await machines("many-file");
    const view = await service.file(key, "font.bin", other("b"));
    expect(view.absPath).toBe(path.join(dirOn("b"), "font.bin"));
    expect(view).not.toHaveProperty("warning");
    expect((await fs.readFile(view.absPath)).equals(FONT)).toBe(true);
  });

  it("an update reaches another machine when it next loads the skill", async () => {
    const { f, src, service, other, key, dirOn } = await machines("many-old");
    const b = other("b");
    await service.get(key, b);
    await writeRaw(f, "skills/alpha/old.txt", null, "drop old");
    const { catalogCommit } = await service.refreshSource(src.id);
    await service.update({ key, catalogCommit: catalogCommit! });
    expect(await exists(path.join(dirOn("b"), "old.txt"))).toBe(true);
    await service.get(key, b);
    expect(await exists(path.join(dirOn("b"), "old.txt"))).toBe(false);
    expect(await exists(path.join(dirOn("b"), "SKILL.md"))).toBe(true);
  });

  it("a failed write gives the content with a warning", async () => {
    const { service, other, key, dirOn } = await machines("many-warn");
    const b = other("b", { writeSkill: async () => Promise.reject(new Error("EACCES: permission denied")) });
    const warning = "The skill's files could not be written to this machine: EACCES: permission denied";
    expect(await service.get(key, b)).toMatchObject({ body: ALPHA, baseDir: dirOn("b"), warning });
    expect(await service.file(key, "scripts/run.sh", b)).toMatchObject({ text: "echo alpha\n", warning });
  });

  it("writes one skill once when a machine asks for it several times at once", async () => {
    const { service, other, key } = await machines("many-once");
    const real = other("b").ops.writeSkill;
    const writeSkill = vi.fn(async (...args: Parameters<typeof real>) => {
      await new Promise((r) => setTimeout(r, 50));
      return real(...args);
    });
    // Two connections of one machine.
    const [b1, b2] = [other("b", { writeSkill }), other("b", { writeSkill })];
    await Promise.all([service.get(key, b1), service.get(key, b2), service.file(key, "SKILL.md", b1)]);
    expect(writeSkill).toHaveBeenCalledTimes(1);
  });

  it("uninstall removes the skill from every connected machine, also when it fails on one", async () => {
    const { service, connected, other, a, key, dirOn } = await machines("many-rm");
    const broken = other("broken", { removeSkill: async () => Promise.reject(new Error("EBUSY")) });
    const b = other("b");
    connected.push(broken, a, b);
    await service.get(key, b);
    expect([await exists(dirOn("local")), await exists(dirOn("b"))]).toEqual([true, true]);
    await service.uninstall(key);
    expect(await exists(dirOn("local"))).toBe(false);
    await vi.waitFor(async () => expect(await exists(dirOn("b"))).toBe(false));
  });

  it("uninstall succeeds when the local folder cannot be removed", async () => {
    const { service, a, key } = await machines("many-locked");
    a.ops.removeSkill = async () => Promise.reject(new Error("EBUSY"));
    await service.uninstall(key);
    expect((await service.listInstalled()).map((s) => s.key)).not.toContain(key);
  });

  it("a machine that does not answer holds up neither uninstall, install nor another machine", async () => {
    const { service, connected, other, a, install, key, dirOn } = await machines("many-slow");
    const b = other("b");
    connected.push(other("slow", { removeSkill: never, skillTrees: never }), a, b);
    await service.get(key, b);
    void service.get(key, connected[0]!);
    await service.uninstall(key);
    await vi.waitFor(async () => expect(await exists(dirOn("b"))).toBe(false));
    await install();
    expect((await service.get(key, b)).baseDir).toBe(dirOn("b"));
    expect(await exists(dirOn("b"))).toBe(true);
  });

  it("a removal that comes after a new install leaves the skill in place", async () => {
    const { service, connected, other, install, key, dirOn } = await machines("many-again");
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const real = other("b").ops.writeSkill;
    const b = other("b", { writeSkill: async (...args) => (await gate, real(...args)) });
    connected.push(b);
    const loading = service.get(key, b);
    await new Promise((r) => setTimeout(r, 100));
    await service.uninstall(key); // waits on b for the write
    await install();
    go();
    await loading;
    await service.get(key, b);
    expect(await exists(path.join(dirOn("b"), "SKILL.md"))).toBe(true);
  });

  it("prune removes the skills that were uninstalled while the machine was away, and no other", async () => {
    const { service, other, install, key, dirOn } = await machines("many-prune");
    await install("beta");
    const b = other("b");
    await service.get(key, b);
    await service.get("many-prune:beta", b);
    await service.uninstall(key);
    expect(await exists(dirOn("b"))).toBe(true);

    expect(await service.prune(b)).toEqual({ removed: [key] });
    expect(await exists(dirOn("b"))).toBe(false);
    expect(await exists(dirOn("b", "beta"))).toBe(true);
    expect(await service.prune(b)).toEqual({ removed: [] });
  });

  it("prune goes on after a skill it cannot remove, then reports the failure", async () => {
    const { service, other, install, key, dirOn } = await machines("many-stuck");
    await install("beta");
    const real = other("b").ops.removeSkill;
    const b = other("b", {
      removeSkill: async (source, skill) => (skill === "alpha" ? Promise.reject(new Error("EBUSY")) : real(source, skill)),
    });
    await service.get(key, b);
    await service.get("many-stuck:beta", b);
    await service.uninstall(key);
    await service.uninstall("many-stuck:beta");
    await expect(service.prune(b)).rejects.toThrow("EBUSY");
    expect(await exists(dirOn("b", "beta"))).toBe(false);
  });
});

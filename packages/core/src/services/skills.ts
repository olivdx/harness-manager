import { HarnessError } from "../errors.js";
import type { Prisma, Skill, SkillSource } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { Machine } from "../machine/types.js";
import { searchSkills, type SkillListing } from "../skills/catalog.js";
import type { SkillFetcher } from "../skills/fetcher.js";
import { isFolder, readSkillFiles, scanSkills } from "../skills/scan.js";
import {
  DEFAULT_SKILL_LIMITS,
  SOURCE_NAME_RE,
  type CatalogEntry,
  type CatalogFile,
  type CatalogWarning,
  type SkillFileData,
  type SkillLimits,
  type SkillSourceSpec,
} from "../skills/types.js";
import { isUniqueViolation } from "./db-errors.js";
import { skillNotFound } from "./required-skills.js";

export interface InstalledState {
  key: string;
  treeSha: string;
  updateAvailable: boolean;
}

export type CatalogEntrySummary = Omit<CatalogEntry, "body">;

export interface SourceView {
  id: string;
  name: string;
  url: string;
  owner: string;
  repo: string;
  ref: string;
  path: string;
  catalogCommit: string | null;
  fetchedAt: Date | null;
  warnings: CatalogWarning[];
  /** The catalog's skills, then the installed skills that are no longer in it (`goneUpstream`). */
  entries: Array<CatalogEntrySummary & { installed: InstalledState | null; goneUpstream: boolean }>;
}

export interface InstalledSkillSummary {
  key: string;
  name: string;
  description: string;
  sourceId: string;
  sourceName: string;
  commitSha: string;
  treeSha: string;
  installedAt: Date;
  updatedAt: Date;
  updateAvailable: boolean;
  goneUpstream: boolean;
}

export interface InstalledSkill extends InstalledSkillSummary {
  sourceUrl: string;
  body: string;
  /** On the machine that asked. */
  baseDir: string;
  files: Array<{ path: string; size: number; isText: boolean }>;
  /** Set when the files in `baseDir` may be missing or old. */
  warning?: string;
}

export interface SkillFileView {
  path: string;
  size: number;
  isText: boolean;
  text: string | null;
  /** On the machine that asked. */
  absPath: string;
  /** Set when the file at `absPath` may be missing or old. */
  warning?: string;
}

interface FetchedCatalog {
  path: string;
  commit: string;
  entries: CatalogEntry[];
  warnings: CatalogWarning[];
}

/** The source and skill of a key of `skillTrees`, which is also the skill's key; a source name has no colon. */
function splitTreeKey(key: string): [source: string, skill: string] {
  const at = key.indexOf(":");
  return [key.slice(0, at), key.slice(at + 1)];
}
const toMachine = (files: Array<{ path: string; content: Uint8Array }>) =>
  files.map((f) => ({ path: f.path, contentBase64: Buffer.from(f.content).toString("base64") }));

const joinPosix = (...parts: string[]) => parts.filter((p) => p.length > 0).join("/");

function sourceUrl(s: Pick<SkillSourceSpec, "owner" | "repo" | "ref" | "path">): string {
  return `https://github.com/${s.owner}/${s.repo}/tree/${joinPosix(s.ref, s.path)}`;
}

function isText(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

const catalogOf = (s: SkillSource): CatalogEntry[] | null => (Array.isArray(s.catalog) ? (s.catalog as unknown as CatalogEntry[]) : null);
const warningsOf = (s: SkillSource): CatalogWarning[] =>
  Array.isArray(s.catalogWarnings) ? (s.catalogWarnings as unknown as CatalogWarning[]) : [];

const notFound = (what: string, fix: string) =>
  new HarnessError({ code: "NOT_FOUND", error: `${what} not found`, why: "It does not exist (or no longer exists).", fix });

const staleCatalog = () =>
  new HarnessError({
    code: "INVALID_STATE",
    error: "The catalog changed since it was shown",
    why: "Skills are only installed or updated to the exact version that was previewed.",
    fix: "Reload the page to see the current catalog, then try again.",
  });

/** Skill sources, their catalogs and the installed skills; machine-wide (no repo). */
export class SkillService {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: HarnessDeps,
    private readonly fetcher: SkillFetcher,
    /** Gets every installed skill at once; other machines get a skill when they load it. */
    private readonly local: Machine,
    private readonly limits: SkillLimits = DEFAULT_SKILL_LIMITS,
    /** The machines connected now. */
    private readonly connected: () => Machine[] = () => [],
  ) {}

  /**
   * Runs the operations with one key one at a time (this process is the only writer). Keys are a source's id,
   * for changes to the database, and a machine with a skill, for that folder; the second may run inside the first.
   */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return next;
  }

  private async fetchCatalog(spec: Omit<SkillSourceSpec, "path"> & { path: string | null }): Promise<FetchedCatalog> {
    const co = await this.fetcher.checkout(spec);
    try {
      let sourcePath = spec.path;
      if (sourcePath === null) {
        sourcePath = (await isFolder(co.root, "skills")) ? "skills" : "";
      }
      if (!(await isFolder(co.root, sourcePath))) {
        throw new HarnessError({
          code: "VALIDATION",
          error: `Folder "${sourcePath}" not found in ${spec.owner}/${spec.repo} at ${spec.ref}`,
          why: "The link points at a folder that does not exist on that branch.",
          fix: "Copy the link from the folder's page on GitHub.",
        });
      }
      const { entries, warnings } = await scanSkills(co.root, sourcePath, co.treeSha, this.limits);
      return { path: sourcePath, commit: co.commit, entries, warnings };
    } finally {
      await co.dispose();
    }
  }

  private async requireSource(id: string): Promise<SkillSource> {
    const s = await this.deps.prisma.skillSource.findUnique({ where: { id } });
    if (!s) throw notFound(`Skill source ${id}`, "Reload the page: the source may have been removed.");
    return s;
  }

  /** The stored files (path and size, code-unit order) of each of `skillIds`. */
  private async fileLists(skillIds: string[]): Promise<Map<string, CatalogFile[]>> {
    const out = new Map<string, CatalogFile[]>(skillIds.map((id) => [id, []]));
    if (skillIds.length === 0) return out;
    const rows = await this.deps.prisma.skillFile.findMany({
      where: { skillId: { in: skillIds } },
      select: { skillId: true, path: true, size: true },
    });
    for (const r of rows) out.get(r.skillId)!.push({ path: r.path, size: r.size });
    for (const list of out.values()) list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return out;
  }

  /** An installed skill that is no longer in its source's catalog, shown from what the database holds. */
  private goneEntry(k: Skill, files: CatalogFile[]): CatalogEntrySummary & { installed: InstalledState; goneUpstream: true } {
    return {
      dir: k.dir,
      name: k.name,
      description: k.description,
      files,
      totalSize: files.reduce((n, f) => n + f.size, 0),
      treeSha: k.treeSha,
      tooLarge: false,
      installed: { key: k.key, treeSha: k.treeSha, updateAvailable: false },
      goneUpstream: true,
    };
  }

  private async view(s: SkillSource, skills: Skill[]): Promise<SourceView> {
    const own = skills.filter((k) => k.sourceId === s.id);
    const byDir = new Map(own.map((k) => [k.dir, k]));
    const catalog = catalogOf(s) ?? [];
    const listed = new Set(catalog.map((e) => e.dir));
    const gone = own.filter((k) => !listed.has(k.dir)).sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
    const goneFiles = await this.fileLists(gone.map((k) => k.id));
    return {
      id: s.id,
      name: s.name,
      url: s.url,
      owner: s.owner,
      repo: s.repo,
      ref: s.ref,
      path: s.path,
      catalogCommit: s.catalogCommit,
      fetchedAt: s.fetchedAt,
      warnings: warningsOf(s),
      entries: [
        ...catalog.map(({ body: _body, ...e }) => {
          const k = byDir.get(e.dir);
          const installed = k ? { key: k.key, treeSha: k.treeSha, updateAvailable: k.treeSha !== e.treeSha } : null;
          return { ...e, installed, goneUpstream: false };
        }),
        ...gone.map((k) => this.goneEntry(k, goneFiles.get(k.id)!)),
      ],
    };
  }

  private summary(k: Skill, s: SkillSource): InstalledSkillSummary {
    const catalog = catalogOf(s);
    const entry = catalog?.find((e) => e.dir === k.dir);
    return {
      key: k.key,
      name: k.name,
      description: k.description,
      sourceId: s.id,
      sourceName: s.name,
      commitSha: k.commitSha,
      treeSha: k.treeSha,
      installedAt: k.installedAt,
      updatedAt: k.updatedAt,
      updateAvailable: !!entry && entry.treeSha !== k.treeSha,
      goneUpstream: catalog !== null && !entry,
    };
  }

  async listSources(): Promise<SourceView[]> {
    const [sources, skills] = await Promise.all([
      this.deps.prisma.skillSource.findMany({ orderBy: { name: "asc" } }),
      this.deps.prisma.skill.findMany(),
    ]);
    return Promise.all(sources.map((s) => this.view(s, skills)));
  }

  private async sourceView(id: string): Promise<SourceView> {
    const s = await this.requireSource(id);
    const skills = await this.deps.prisma.skill.findMany({ where: { sourceId: id } });
    return this.view(s, skills);
  }

  async addSource(input: { url: string; name?: string }): Promise<SourceView> {
    const spec = await this.fetcher.resolve(input.url);
    const name = input.name?.trim() || spec.repo.toLowerCase();
    if (!SOURCE_NAME_RE.test(name)) {
      throw new HarnessError({
        code: "VALIDATION",
        error: `Invalid source name "${name}"`,
        why: "A source name is 1-32 lowercase letters, digits or dashes, starting with a letter or digit; it prefixes skill names (source:skill).",
        fix: "Give a name such as my-skills.",
      });
    }
    const taken = () =>
      new HarnessError({
        code: "INVALID_STATE",
        error: `A skill source named "${name}" already exists`,
        why: "Source names are unique: they prefix the names of their skills.",
        fix: "Give this source another name, or refresh the existing one.",
      });
    if (await this.deps.prisma.skillSource.findUnique({ where: { name } })) throw taken();
    const cat = await this.fetchCatalog(spec);
    try {
      const created = await this.deps.prisma.skillSource.create({
        data: {
          name,
          url: sourceUrl({ ...spec, path: cat.path }),
          owner: spec.owner,
          repo: spec.repo,
          ref: spec.ref,
          path: cat.path,
          catalogCommit: cat.commit,
          catalog: cat.entries as unknown as Prisma.InputJsonValue,
          catalogWarnings: cat.warnings as unknown as Prisma.InputJsonValue,
          fetchedAt: this.deps.now(),
        },
      });
      return await this.view(created, []);
    } catch (e) {
      if (isUniqueViolation(e)) throw taken();
      throw e;
    }
  }

  refreshSource(sourceId: string): Promise<SourceView> {
    return this.serial(sourceId, async () => {
      const s = await this.requireSource(sourceId);
      const cat = await this.fetchCatalog(s);
      await this.deps.prisma.skillSource.update({
        where: { id: s.id },
        data: {
          catalogCommit: cat.commit,
          catalog: cat.entries as unknown as Prisma.InputJsonValue,
          catalogWarnings: cat.warnings as unknown as Prisma.InputJsonValue,
          fetchedAt: this.deps.now(),
        },
      });
      return this.sourceView(s.id);
    });
  }

  removeSource(sourceId: string): Promise<void> {
    return this.serial(sourceId, async () => {
      const s = await this.requireSource(sourceId);
      const installed = await this.deps.prisma.skill.count({ where: { sourceId } });
      if (installed > 0) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: `Source "${s.name}" still has ${installed} installed skill(s)`,
          why: "Removing a source would orphan the skills installed from it.",
          fix: "Uninstall its skills first, then remove the source.",
        });
      }
      await this.deps.prisma.skillSource.delete({ where: { id: s.id } });
    });
  }

  async catalogEntry(
    sourceId: string,
    dir: string,
  ): Promise<CatalogEntry & { installed: InstalledState | null; goneUpstream: boolean }> {
    const s = await this.requireSource(sourceId);
    const entry = catalogOf(s)?.find((e) => e.dir === dir);
    const k = await this.deps.prisma.skill.findFirst({ where: { sourceId, dir } });
    if (!entry) {
      // Installed but no longer upstream: still shown (from the database) so it can be uninstalled.
      if (k) return { ...this.goneEntry(k, (await this.fileLists([k.id])).get(k.id)!), body: k.body };
      throw notFound(`Skill "${dir}" in source "${s.name}"`, "Reload the page to see the current catalog.");
    }
    const installed = k ? { key: k.key, treeSha: k.treeSha, updateAvailable: k.treeSha !== entry.treeSha } : null;
    return { ...entry, installed, goneUpstream: false };
  }

  /**
   * Installs (or reinstalls) `entries` of `s` exactly as the catalog shows them: every check runs before
   * anything is written, so a refused call changes nothing.
   */
  private async apply(s: SkillSource, entries: CatalogEntry[], catalogCommit: string): Promise<InstalledSkillSummary[]> {
    if (s.catalogCommit === null || s.catalogCommit !== catalogCommit) throw staleCatalog();
    for (const e of entries) {
      if (e.tooLarge) {
        throw new HarnessError({
          code: "VALIDATION",
          error: `Skill "${e.name}" is too large to install`,
          why: `A skill may hold files up to ${this.limits.fileMax} bytes each and ${this.limits.totalMax} bytes in total.`,
          fix: "Install it by other means, or ask its authors to slim it down.",
        });
      }
    }
    if (entries.length === 0) return [];

    const co = await this.fetcher.checkout(s);
    const prepared: Array<{ entry: CatalogEntry; files: SkillFileData[] }> = [];
    try {
      for (const entry of entries) {
        const rel = joinPosix(s.path, entry.dir);
        const sha = await co.treeSha(rel).catch(() => null);
        if (sha !== entry.treeSha) {
          throw new HarnessError({
            code: "INVALID_STATE",
            error: `Skill "${entry.name}" changed on GitHub since the catalog was loaded`,
            why: "Skills are only installed or updated to the exact version that was previewed.",
            fix: "Refresh the source to see the new version, then install or update it.",
          });
        }
        prepared.push({ entry, files: await readSkillFiles(co.root, rel) });
      }
    } finally {
      await co.dispose();
    }

    const { prisma } = this.deps;
    await prisma.$transaction(async (tx) => {
      for (const { entry, files } of prepared) {
        const key = `${s.name}:${entry.name}`;
        const data = {
          sourceId: s.id,
          dir: entry.dir,
          name: entry.name,
          description: entry.description,
          body: entry.body,
          commitSha: co.commit,
          treeSha: entry.treeSha,
        };
        const skill = await tx.skill.upsert({ where: { key }, create: { key, ...data }, update: data });
        await tx.skillFile.deleteMany({ where: { skillId: skill.id } });
        await tx.skillFile.createMany({
          data: files.map((f) => ({
            skillId: skill.id,
            path: f.path,
            content: new Uint8Array(f.content),
            size: f.content.length,
            isText: isText(f.content),
          })),
        });
      }
    });
    for (const { entry } of prepared) {
      // The database is the source of truth: a folder that cannot be written now (e.g. locked on Windows)
      // keeps its old tree record, so get() and syncMirror() rewrite it later.
      await this.align(this.local, `${s.name}:${entry.name}`, { rewrite: true }).catch(() => undefined);
    }

    const fresh = await this.requireSource(s.id);
    const keys = prepared.map((p) => `${s.name}:${p.entry.name}`);
    const rows = await prisma.skill.findMany({ where: { key: { in: keys } }, orderBy: { key: "asc" } });
    return rows.map((k) => this.summary(k, fresh));
  }

  install(input: { sourceId: string; dir: string; catalogCommit: string }): Promise<InstalledSkillSummary> {
    return this.serial(input.sourceId, async () => {
      const s = await this.requireSource(input.sourceId);
      const entry = catalogOf(s)?.find((e) => e.dir === input.dir);
      if (!entry) throw notFound(`Skill "${input.dir}" in source "${s.name}"`, "Reload the page to see the current catalog.");
      const [done] = await this.apply(s, [entry], input.catalogCommit);
      return done!;
    });
  }

  installAll(input: { sourceId: string; catalogCommit: string }): Promise<InstalledSkillSummary[]> {
    return this.serial(input.sourceId, async () => {
      const s = await this.requireSource(input.sourceId);
      const installed = new Set((await this.deps.prisma.skill.findMany({ where: { sourceId: s.id } })).map((k) => k.dir));
      const todo = (catalogOf(s) ?? []).filter((e) => !e.tooLarge && !installed.has(e.dir));
      if (s.catalogCommit !== input.catalogCommit) throw staleCatalog();
      return this.apply(s, todo, input.catalogCommit);
    });
  }

  async update(input: { key: string; catalogCommit: string }): Promise<InstalledSkillSummary> {
    const k = await this.requireSkill(input.key);
    return this.serial(k.sourceId, async () => {
      const s = await this.requireSource(k.sourceId);
      const entry = catalogOf(s)?.find((e) => e.dir === k.dir);
      if (!entry) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: `Skill "${k.key}" is no longer in its source`,
          why: "The skill was removed upstream, so there is no newer version to update to.",
          fix: "Keep it as it is, or uninstall it.",
        });
      }
      if (entry.name !== k.name) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: `Skill "${k.key}" was renamed upstream to "${entry.name}"`,
          why: "Updating would install it under the new name next to the old one.",
          fix: `Uninstall "${k.key}", then install "${s.name}:${entry.name}".`,
        });
      }
      const [done] = await this.apply(s, [entry], input.catalogCommit);
      return done!;
    });
  }

  /**
   * Uninstalled once the database says so. The other connected machines remove their copy in the background, as
   * one of them may take a minute to fail; what a machine keeps is pruned when it connects again.
   */
  async uninstall(key: string): Promise<void> {
    const k = await this.requireSkill(key);
    await this.serial(k.sourceId, async () => {
      await this.deps.prisma.skill.delete({ where: { id: k.id } });
      const drop = (machine: Machine) => this.align(machine, key).catch(() => undefined);
      for (const machine of this.connected()) if (machine !== this.local) void drop(machine);
      await drop(this.local);
    });
  }

  async listInstalled(): Promise<InstalledSkillSummary[]> {
    const rows = await this.deps.prisma.skill.findMany({ include: { source: true }, orderBy: { key: "asc" } });
    return rows.map((k) => this.summary(k, k.source));
  }

  /** Keyword search over the installed skills, including the ones too many to list in the context. */
  async search(q: { query: string; source?: string; limit?: number }): Promise<{ skills: SkillListing[]; total: number }> {
    const rows = await this.deps.prisma.skill.findMany({ select: { key: true, description: true } });
    return searchSkills(rows.map((k) => ({ name: k.key, description: k.description })), q);
  }

  private async requireSkill(key: string): Promise<Skill> {
    const k = await this.deps.prisma.skill.findUnique({ where: { key } });
    if (k) return k;
    throw await skillNotFound(this.deps.prisma, key);
  }

  /** The skill, with its files brought up to date on `machine`, where the agent runs its scripts. */
  async get(key: string, machine: Machine): Promise<InstalledSkill> {
    const k = await this.requireSkill(key);
    const [s, files] = await Promise.all([
      this.requireSource(k.sourceId),
      this.deps.prisma.skillFile.findMany({ where: { skillId: k.id }, select: { path: true, size: true, isText: true } }),
    ]);
    // Code-unit order (as the scanner lists them), not the database collation.
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const delivered = await this.deliver(machine, key);
    const baseDir = await machine.ops.skillPath(s.name, k.name);
    return { ...this.summary(k, s), sourceUrl: s.url, body: k.body, baseDir, files, ...delivered };
  }

  /** One file of the skill, whose files are brought up to date on `machine`. */
  async file(key: string, filePath: string, machine: Machine): Promise<SkillFileView> {
    const k = await this.requireSkill(key);
    const s = await this.requireSource(k.sourceId);
    const row = await this.deps.prisma.skillFile.findUnique({ where: { skillId_path: { skillId: k.id, path: filePath } } });
    if (!row) throw notFound(`File "${filePath}" of skill "${key}"`, "Use a path from the skill's files list.");
    const content = Buffer.from(row.content);
    const delivered = await this.deliver(machine, key);
    return {
      path: row.path,
      size: row.size,
      isText: row.isText,
      text: row.isText ? content.toString("utf8") : null,
      absPath: await machine.ops.skillPath(s.name, k.name, row.path),
      ...delivered,
    };
  }

  /**
   * Brings the machine's folder of one skill in line with what the database holds now: writes it when its tree
   * differs (`rewrite`: always), removes it when the skill is not installed. One at a time per machine and skill,
   * so the last one to run leaves the current state, whatever order they were asked for. True when it wrote.
   */
  private align(machine: Machine, key: string, opts: { rewrite?: boolean } = {}): Promise<boolean> {
    const { ops } = machine;
    return this.serial(JSON.stringify([machine.id, key]), async () => {
      const k = await this.deps.prisma.skill.findUnique({ where: { key }, include: { source: true } });
      if (!k) {
        const [source, name] = splitTreeKey(key);
        await ops.removeSkill(source, name);
        return false;
      }
      if (!opts.rewrite && (await ops.skillTrees())[key] === k.treeSha) return false;
      const files = await this.deps.prisma.skillFile.findMany({ where: { skillId: k.id } });
      await ops.writeSkill(k.source.name, k.name, toMachine(files), k.treeSha);
      return true;
    });
  }

  /** Aligns the skill's folder before an agent uses it; a failure is a warning, because the content is still good. */
  private async deliver(machine: Machine, key: string): Promise<{ warning?: string }> {
    try {
      await this.align(machine, key);
      return {};
    } catch (e) {
      const reason = e instanceof HarnessError ? e.error : e instanceof Error ? e.message : String(e);
      return { warning: `The skill's files could not be written to this machine: ${reason}` };
    }
  }

  /** Writes every installed skill whose folder on the machine is missing or out of date. */
  async syncMirror(machine: Machine): Promise<{ written: number }> {
    const rows = await this.deps.prisma.skill.findMany({ select: { key: true, treeSha: true } });
    const trees = await machine.ops.skillTrees();
    let written = 0;
    for (const k of rows) if (trees[k.key] !== k.treeSha && (await this.align(machine, k.key))) written++;
    return { written };
  }

  /**
   * Removes the skills the machine still has but the database does not, e.g. uninstalled while it was away.
   * Rejects with the first failure, after trying them all.
   */
  async prune(machine: Machine): Promise<{ removed: string[] }> {
    // The machine first: a skill installed in between is then not taken for a removed one.
    const present = Object.keys(await machine.ops.skillTrees());
    const rows = await this.deps.prisma.skill.findMany({ where: { key: { in: present } }, select: { key: true } });
    const installed = new Set(rows.map((k) => k.key));
    const removed = present.filter((key) => !installed.has(key)).sort();
    const results = await Promise.allSettled(removed.map((key) => this.align(machine, key)));
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    return { removed };
  }
}

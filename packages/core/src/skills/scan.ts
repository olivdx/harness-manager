import { promises as fs } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  DEFAULT_SKILL_LIMITS,
  SKILL_NAME_RE,
  type CatalogEntry,
  type CatalogFile,
  type CatalogWarning,
  type SkillFileData,
  type SkillLimits,
} from "./types.js";

const FRONT_MATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** The `name` and `description` of a SKILL.md front matter block; null when there is no block. */
export function parseSkillFrontmatter(md: string): { name?: string; description?: string } | null {
  const m = FRONT_MATTER_RE.exec(md);
  if (!m) return null;
  let data: unknown;
  try {
    data = parseYaml(m[1]!);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null) return {};
  const { name, description } = data as Record<string, unknown>;
  const out: { name?: string; description?: string } = {};
  if (typeof name === "string" && name.trim()) out.name = name.trim();
  if (typeof description === "string" && description.trim()) out.description = description.trim();
  return out;
}

const joinPosix = (...parts: string[]) => parts.filter((p) => p.length > 0).join("/");

/** Whether `rel` (POSIX; "" is the root) is a folder of the checkout at `root`. */
export async function isFolder(root: string, rel: string): Promise<boolean> {
  const st = await fs.stat(path.join(root, ...rel.split("/").filter(Boolean))).catch(() => null);
  return st?.isDirectory() ?? false;
}

async function isFile(abs: string): Promise<boolean> {
  try {
    return (await fs.lstat(abs)).isFile();
  } catch {
    return false;
  }
}

/**
 * Regular files under `abs`, recursively, as POSIX paths relative to it; symlinks, specials and `.git`
 * (the checkout's own repository, when the skill is the repo root) are skipped.
 */
async function walk(abs: string, rel = ""): Promise<Array<{ path: string; abs: string; size: number }>> {
  const out: Array<{ path: string; abs: string; size: number }> = [];
  const names = (await fs.readdir(abs)).sort();
  for (const name of names) {
    if (name === ".git") continue;
    const childAbs = path.join(abs, name);
    const childRel = joinPosix(rel, name);
    const st = await fs.lstat(childAbs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...(await walk(childAbs, childRel)));
    else if (st.isFile()) out.push({ path: childRel, abs: childAbs, size: st.size });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The skills of a source: the source path itself when it holds SKILL.md, otherwise each folder directly
 * under it that holds SKILL.md. `treeSha` receives the skill folder's path relative to `root`.
 */
export async function scanSkills(
  root: string,
  sourcePath: string,
  treeSha: (rel: string) => Promise<string>,
  limits: SkillLimits = DEFAULT_SKILL_LIMITS,
): Promise<{ entries: CatalogEntry[]; warnings: CatalogWarning[] }> {
  const base = path.join(root, ...sourcePath.split("/").filter(Boolean));
  const candidates: string[] = [];
  if (await isFile(path.join(base, "SKILL.md"))) {
    candidates.push("");
  } else {
    for (const name of (await fs.readdir(base)).sort()) {
      const st = await fs.lstat(path.join(base, name));
      if (st.isDirectory() && (await isFile(path.join(base, name, "SKILL.md")))) candidates.push(name);
    }
  }

  const entries: CatalogEntry[] = [];
  const warnings: CatalogWarning[] = [];
  const taken = new Map<string, string>();
  for (const dir of candidates) {
    const abs = dir ? path.join(base, dir) : base;
    const body = await fs.readFile(path.join(abs, "SKILL.md"), "utf8");
    const front = parseSkillFrontmatter(body);
    if (!front?.description) {
      warnings.push({ dir, reason: "SKILL.md has no description in its front matter" });
      continue;
    }
    const folderName = dir || sourcePath.split("/").filter(Boolean).pop() || "";
    const name = front.name && SKILL_NAME_RE.test(front.name) ? front.name : folderName;
    if (!SKILL_NAME_RE.test(name)) {
      warnings.push({ dir, reason: `no valid skill name (front matter name and folder name are not allowed): "${front.name ?? folderName}"` });
      continue;
    }
    const first = taken.get(name);
    if (first !== undefined) {
      warnings.push({ dir, reason: `duplicate name "${name}" (already used by folder "${first}")` });
      continue;
    }
    taken.set(name, dir);
    const walked = await walk(abs);
    const files: CatalogFile[] = walked.map((f) => ({ path: f.path, size: f.size }));
    const totalSize = files.reduce((n, f) => n + f.size, 0);
    entries.push({
      dir,
      name,
      description: front.description,
      body,
      files,
      totalSize,
      treeSha: await treeSha(joinPosix(sourcePath, dir)),
      tooLarge: totalSize > limits.totalMax || files.some((f) => f.size > limits.fileMax),
    });
  }
  return { entries, warnings };
}

/** Every regular file of the folder `rel` under `root`, byte-exact, sorted by POSIX path. */
export async function readSkillFiles(root: string, rel: string): Promise<SkillFileData[]> {
  const walked = await walk(path.join(root, ...rel.split("/").filter(Boolean)));
  return Promise.all(walked.map(async (f) => ({ path: f.path, content: await fs.readFile(f.abs) })));
}

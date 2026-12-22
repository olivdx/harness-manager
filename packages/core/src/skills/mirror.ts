import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessError } from "../errors.js";
import type { SkillFileData } from "./types.js";

/** `HARNESS_SKILLS_DIR`, else `~/.harness/skills`: outside every repo. */
export function defaultSkillsDir(): string {
  const env = process.env.HARNESS_SKILLS_DIR?.trim();
  return env ? path.resolve(env) : path.join(os.homedir(), ".harness", "skills");
}

function badPath(what: string): HarnessError {
  return new HarnessError({
    code: "VALIDATION",
    error: `Unsafe skill path: ${what}`,
    why: "A skill folder or file must stay inside the skills directory.",
    fix: "Use plain names without slashes, backslashes or dot segments.",
  });
}

function checkSegment(seg: string): void {
  if (!seg || seg === "." || seg === ".." || /[\\/]/.test(seg)) throw badPath(JSON.stringify(seg));
}

const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1000, 1000];

/** `fs.rename` that waits out a short Windows lock (antivirus, a process working inside the folder). */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= RETRY_DELAYS_MS.length || code === undefined || !RETRY_CODES.has(code)) throw e;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/**
 * On-disk copy of every installed skill, so agents can read its files and run its scripts.
 * The database is the source of truth: each folder's tree SHA is recorded in `<root>/.trees/<source>/<skill>`
 * (outside the skill folder), and a folder whose record differs from the database is rewritten from it.
 */
export class SkillMirror {
  constructor(readonly root: string) {}

  dirFor(source: string, skill: string): string {
    checkSegment(source);
    checkSegment(skill);
    return path.join(this.root, source, skill);
  }

  private markerFor(source: string, skill: string): string {
    checkSegment(source);
    checkSegment(skill);
    return path.join(this.root, ".trees", source, skill);
  }

  /** Replaces the skill's folder with exactly `files` (written to a sibling, then swapped in) and records `treeSha`. */
  async write(source: string, skill: string, files: SkillFileData[], treeSha: string): Promise<void> {
    const dest = this.dirFor(source, skill);
    const marker = this.markerFor(source, skill);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${randomUUID()}`;
    try {
      await fs.mkdir(tmp);
      for (const f of files) {
        const parts = f.path.split("/");
        if (parts.some((p) => !p || p === "." || p === ".." || p.includes("\\"))) throw badPath(f.path);
        const target = path.join(tmp, ...parts);
        await fs.mkdir(path.dirname(target), { recursive: true });
        // A script with a shebang stays runnable on POSIX (the mode is ignored on Windows).
        const mode = f.content.subarray(0, 2).toString("latin1") === "#!" ? 0o755 : 0o644;
        await fs.writeFile(target, f.content, { mode });
      }
      const old = `${dest}.old-${randomUUID()}`;
      let moved = false;
      try {
        await renameWithRetry(dest, old);
        moved = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await renameWithRetry(tmp, dest);
      if (moved) await fs.rm(old, { recursive: true, force: true, maxRetries: 5 });
      await fs.mkdir(path.dirname(marker), { recursive: true });
      await fs.writeFile(marker, treeSha);
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
      throw e;
    }
  }

  async remove(source: string, skill: string): Promise<void> {
    await fs.rm(this.dirFor(source, skill), { recursive: true, force: true, maxRetries: 5 });
    await fs.rm(this.markerFor(source, skill), { force: true });
  }

  /** The tree SHA the folder was last written with; null when the folder or its record is missing. */
  async treeOf(source: string, skill: string): Promise<string | null> {
    if (!(await this.exists(source, skill))) return null;
    try {
      return (await fs.readFile(this.markerFor(source, skill), "utf8")).trim() || null;
    } catch {
      return null;
    }
  }

  async exists(source: string, skill: string): Promise<boolean> {
    try {
      return (await fs.stat(this.dirFor(source, skill))).isDirectory();
    } catch {
      return false;
    }
  }
}

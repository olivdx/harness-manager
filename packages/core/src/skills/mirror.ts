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

/**
 * On-disk copy of every installed skill, so agents can read its files and run its scripts.
 * The database is the source of truth; this folder is rebuilt from it when missing.
 */
export class SkillMirror {
  constructor(readonly root: string) {}

  dirFor(source: string, skill: string): string {
    checkSegment(source);
    checkSegment(skill);
    return path.join(this.root, source, skill);
  }

  /** Replaces the skill's folder with exactly `files` (written to a sibling, then swapped in). */
  async write(source: string, skill: string, files: SkillFileData[]): Promise<void> {
    const dest = this.dirFor(source, skill);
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
        await fs.rename(dest, old);
        moved = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await fs.rename(tmp, dest);
      if (moved) await fs.rm(old, { recursive: true, force: true, maxRetries: 5 });
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
      throw e;
    }
  }

  async remove(source: string, skill: string): Promise<void> {
    await fs.rm(this.dirFor(source, skill), { recursive: true, force: true, maxRetries: 5 });
  }

  async exists(source: string, skill: string): Promise<boolean> {
    try {
      return (await fs.stat(this.dirFor(source, skill))).isDirectory();
    } catch {
      return false;
    }
  }
}

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessError } from "../errors.js";
import type { SkillSourceSpec } from "./types.js";
import { githubRemote, parseGithubUrl, splitRef } from "./url.js";

/** A shallow checkout of one ref; `dispose` removes it. */
export interface Checkout {
  commit: string;
  root: string;
  /** Tree SHA of the folder `rel` (POSIX, relative to the root; "" = the root) at `commit`. */
  treeSha(rel: string): Promise<string>;
  dispose(): Promise<void>;
}

export interface SkillFetcher {
  /** Owner, repo and ref of a GitHub link; `path` is null when the link has no /tree/ part. */
  resolve(url: string): Promise<Omit<SkillSourceSpec, "path"> & { path: string | null }>;
  checkout(src: Omit<SkillSourceSpec, "path">): Promise<Checkout>;
}

export interface GitSkillFetcherOptions {
  /** Clone URL for a repo; defaults to https://github.com/<owner>/<repo>.git (tests point it at local fixtures). */
  remoteUrl?: (owner: string, repo: string) => string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * No credential prompt of any kind (terminal or Git Credential Manager window): a private or missing
 * repo fails at once. Line endings are never rewritten, so skill files stay byte-exact.
 */
const SAFE_CONFIG = ["-c", "credential.helper=", "-c", "core.autocrlf=false", "-c", "core.eol=lf"];

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_LFS_SKIP_SMUDGE: "1",
    LC_ALL: "C",
  };
}

function runGit(args: string[], opts: { cwd?: string; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...SAFE_CONFIG, ...args],
      { cwd: opts.cwd, env: gitEnv(), timeout: opts.timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const text = (typeof stderr === "string" && stderr.trim()) || error.message;
          reject(new Error(text));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function unavailable(owner: string, repo: string, cause: unknown): HarnessError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new HarnessError({
    code: "SOURCE_UNAVAILABLE",
    error: `Could not read github.com/${owner}/${repo}`,
    why: detail.slice(0, 500),
    fix: "Check the link: the repository must exist, be public and be reachable from this machine. Then try again.",
  });
}

const stripRef = (name: string) => name.replace(/^refs\/(heads|tags)\//, "").replace(/\^\{\}$/, "");

/** Reads skill sources with the git CLI (no GitHub API, so no rate limit). */
export class GitSkillFetcher implements SkillFetcher {
  private readonly remoteUrl: (owner: string, repo: string) => string;
  private readonly timeoutMs: number;

  constructor(opts: GitSkillFetcherOptions = {}) {
    this.remoteUrl = opts.remoteUrl ?? githubRemote;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async remote(owner: string, repo: string, args: string[]): Promise<string> {
    try {
      return await runGit(args, { timeoutMs: this.timeoutMs });
    } catch (e) {
      throw unavailable(owner, repo, e);
    }
  }

  async resolve(url: string): Promise<Omit<SkillSourceSpec, "path"> & { path: string | null }> {
    const { owner, repo, tail } = parseGithubUrl(url);
    const remote = this.remoteUrl(owner, repo);
    if (tail.length === 0) {
      const out = await this.remote(owner, repo, ["ls-remote", "--symref", "--", remote, "HEAD"]);
      const m = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(out);
      if (!m) throw unavailable(owner, repo, new Error("the repository has no default branch"));
      return { owner, repo, ref: m[1]!, path: null };
    }
    const out = await this.remote(owner, repo, ["ls-remote", "--heads", "--tags", "--", remote]);
    const refs = out
      .split("\n")
      .map((line) => line.split("\t")[1]?.trim())
      .filter((name): name is string => !!name)
      .map(stripRef);
    const { ref, path: sourcePath } = splitRef(tail, refs);
    return { owner, repo, ref, path: sourcePath };
  }

  async checkout(src: Omit<SkillSourceSpec, "path">): Promise<Checkout> {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skill-"));
    const root = path.join(tmp, "repo");
    const dispose = () => fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
    try {
      const remote = this.remoteUrl(src.owner, src.repo);
      await this.remote(src.owner, src.repo, [
        "clone",
        "--quiet",
        "--depth",
        "1",
        "--single-branch",
        "--no-tags",
        "--branch",
        src.ref,
        "--",
        remote,
        root,
      ]);
      const local = (args: string[]) => runGit(args, { cwd: root, timeoutMs: this.timeoutMs }).then((s) => s.trim());
      const commit = await local(["rev-parse", "HEAD"]);
      return {
        commit,
        root,
        treeSha: (rel) => local(["rev-parse", rel ? `HEAD:${rel}` : "HEAD^{tree}"]),
        dispose,
      };
    } catch (e) {
      await dispose();
      throw e instanceof HarnessError ? e : unavailable(src.owner, src.repo, e);
    }
  }
}

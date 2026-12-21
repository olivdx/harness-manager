import { execFile } from "node:child_process";

export class GitCommandError extends Error {
  readonly args: string[];
  readonly stderr: string;
  readonly exitCode: number | null;

  constructor(args: string[], stderr: string, exitCode: number | null, cause?: unknown) {
    super(`git ${args.join(" ")} failed (exit ${exitCode ?? "none"}): ${stderr.trim()}`, { cause });
    this.name = "GitCommandError";
    this.args = args;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

/** Runs git without a shell and returns trimmed stdout. Read-only use only. */
export function git(cwd: string, args: string[]): Promise<string> {
  return gitRaw(cwd, args).then((out) => out.trim());
}

/** Like `git` but returns stdout untrimmed (for NUL/record-delimited output). */
export function gitRaw(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          const exitCode = typeof code === "number" ? code : null;
          const text = typeof stderr === "string" && stderr.length > 0 ? stderr : error.message;
          reject(new GitCommandError(args, text, exitCode, error));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

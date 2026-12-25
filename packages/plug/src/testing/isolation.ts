import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

/** Throws unless `folder` is inside the temporary folder: the centre prunes the skills folder of a plug that connects. */
export function assertTemporary(folder: string | undefined): void {
  const rel = folder === undefined ? ".." : path.relative(os.tmpdir(), folder);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`a test plug would use ${folder ?? "the default folder"}, outside ${os.tmpdir()}`);
  }
}

/** The same for a child process with exactly `env`: asks a real one where its home and skills folder are. */
export function assertIsolated(env: Record<string, string>): void {
  const script = "process.stdout.write(JSON.stringify([require('os').homedir(), process.env.HARNESS_SKILLS_DIR || null]))";
  const [home, skills] = JSON.parse(execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8", windowsHide: true }));
  assertTemporary(home);
  if (skills !== null) assertTemporary(skills);
}

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { vi, expect } from "vitest";

/** A command whose child process runs for a minute; both write their pid. */
export const LONG_SCRIPT = {
  "long.js": `
const fs = require("fs");
fs.writeFileSync("parent.pid", process.pid + ";");
require("child_process").spawn(process.execPath, ["child.js"], { stdio: "inherit" });
setTimeout(() => {}, 60000);
`,
  "child.js": `require("fs").writeFileSync("child.pid", process.pid + ";"); setTimeout(() => {}, 60000);`,
  ".gitignore": "*.pid\n",
};
export const LONG = "node long.js";

export const until = (cond: () => unknown, timeout = 5000) =>
  vi.waitFor(async () => expect(await cond()).toBeTruthy(), { timeout, interval: 25 });

/** The pids of LONG and its child, once both run in `wt`. */
export async function longPids(wt: string): Promise<number[]> {
  const files = ["parent.pid", "child.pid"].map((f) => path.join(wt, f));
  await until(() => files.every((f) => existsSync(f) && readFileSync(f, "utf8").endsWith(";")), 20_000);
  return files.map((f) => Number.parseInt(readFileSync(f, "utf8"), 10));
}

export function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

import { promises as fs, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { describeMachineOps } from "./contract.js";
import { LOCAL_MACHINE_ID, localMachine, localOps } from "./index.js";

describeMachineOps("local", async () => {
  const skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-machine-skills-"));
  return { ops: localOps({ skillsDir }), close: () => fs.rm(skillsDir, { recursive: true, force: true }) };
});

describe("localOps", () => {
  afterEach(() => {
    delete process.env.HARNESS_KEY;
  });

  it("keeps hidden variables from the commands it runs", async () => {
    process.env.HARNESS_KEY = "hm_test";
    const req = { command: `node -e "process.stdout.write(process.env.HARNESS_KEY||'')"`, cwd: os.tmpdir(), shell: null, timeoutSec: 30 };
    expect((await localOps().exec(req)).stdoutTail).toBe("hm_test");
    expect(await localOps({ hideEnv: ["HARNESS_KEY"] }).exec(req)).toMatchObject({ exitCode: 0, stdoutTail: "" });
  });
});

describe("localMachine", () => {
  it("is the machine of this process, whose connection never closes", () => {
    const m = localMachine({ maxParallelRuns: 3 });
    expect(m).toMatchObject({ id: LOCAL_MACHINE_ID, maxParallelRuns: 3 });
    expect(m.closed.aborted).toBe(false);
  });
});

const src = fileURLToPath(new URL("..", import.meta.url));
const mcpSrc = path.resolve(src, "../../mcp/src");

interface Import {
  from: string;
  /** Imported names without type-only ones; `*` for a namespace, side-effect, default or dynamic import. */
  values: string[];
}

/** The imports and re-exports of a file that remain when it runs. */
function valueImports(code: string): Import[] {
  const out: Import[] = [];
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*["']([^"']+)["']/gm)) {
    if (m[1]) continue;
    const named = /^\{([\s\S]*)\}$/.exec(m[2]!);
    const values = named
      ? named[1]!
          .split(",")
          .map((n) => n.trim())
          .filter((n) => n && !n.startsWith("type "))
          .map((n) => n.split(/\s+as\s+/)[0]!)
      : ["*"];
    if (values.length > 0) out.push({ from: m[3]!, values });
  }
  for (const m of code.matchAll(/(?:^\s*import|\bimport\s*\()\s*["']([^"']+)["']/gm)) out.push({ from: m[1]!, values: ["*"] });
  return out;
}

describe("module boundaries", () => {
  it("reads imports the way they run", () => {
    const code = [
      'import type { A } from "a";',
      'import { type B } from "b";',
      'import {\n  c,\n  type C,\n} from "c";',
      'import * as d from "d";',
      'export { e as f } from "e";',
      'import "g";',
      'await import("h");',
    ].join("\r\n");
    expect(valueImports(code)).toEqual([
      { from: "c", values: ["c"] },
      { from: "d", values: ["*"] },
      { from: "e", values: ["e"] },
      { from: "g", values: ["*"] },
      { from: "h", values: ["*"] },
    ]);
  });

  it("@harness/core/machine loads neither Prisma nor pg", () => {
    const seen = new Set<string>();
    const packages = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const { from } of valueImports(readFileSync(file, "utf8"))) {
        if (from.startsWith(".")) visit(path.resolve(path.dirname(file), from.replace(/\.js$/, ".ts")));
        else packages.add(from);
      }
    };
    visit(path.join(src, "machine", "index.ts"));
    const files = [...seen].map((f) => path.relative(src, f).replaceAll("\\", "/"));
    expect(files).toEqual(expect.arrayContaining(["machine/local.ts", "git/inspect.ts", "runner/exec.ts", "skills/mirror.ts"]));
    expect(files.filter((f) => f.startsWith("generated/"))).toEqual([]);
    expect([...packages].filter((p) => p === "pg" || p.startsWith("@prisma/") || p === "vitest")).toEqual([]);
  });

  it("services and tools reach git, commands and files only through a Machine", () => {
    const listed = (dir: string) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".spec.ts"))
        .map((f) => path.join(dir, f));
    const files = [...listed(path.join(src, "services")), ...listed(mcpSrc)].filter((f) => f !== path.join(mcpSrc, "runtime.ts"));
    expect(files.length).toBeGreaterThan(20);

    const problems: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      const report = (what: string) => problems.push(`${path.basename(file)}: ${what}`);
      for (const { from, values } of valueImports(code)) {
        if (/(^|\/)git\/(inspect|git)\.js$/.test(from)) report(from);
        if (/^(node:)?fs(\/promises)?$/.test(from)) report(from);
        for (const v of values) if (["execCommand", "inspectWorktree", "SkillMirror"].includes(v)) report(v);
      }
      if (/\bnormalizePath\s*\(/.test(code)) report("normalizePath()");
    }
    expect(problems).toEqual([]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Feature } from "../generated/prisma/client.js";
import { HarnessError } from "../errors.js";
import { assertEditable, assertMeaningfulVerification, assertNoDependencyCycle } from "./rules.js";
import {
  DEFAULT_DEBUG_PATTERNS,
  DEFAULT_TRACE_COMMIT_PATTERNS,
  DEFAULT_TRACE_FILE_GLOBS,
  findDebugLines,
  findTraceCommits,
  findTraceFiles,
} from "./scan.js";
import { OPERATING_RULES } from "./operating-rules.js";
import { DEFAULT_AGENTS } from "./default-agents.js";
import { HARNESS_TOOL_NAMES } from "./tool-names.js";

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof HarnessError ? e.code : "OTHER";
  }
  return undefined;
}

describe("assertMeaningfulVerification", () => {
  it.each(["", "   ", "true", ":", "exit 0", " EXIT 0 ", "echo ok", "printf x", "Write-Host hi", "Write-Output hi"])(
    "rejects %j",
    (c) => expect(codeOf(() => assertMeaningfulVerification(c))).toBe("TRIVIAL_VERIFICATION"),
  );
  it.each(["pnpm test", "node check.js", "echo x | grep x", "echo a && pnpm test"])("accepts %j", (c) =>
    expect(codeOf(() => assertMeaningfulVerification(c))).toBeUndefined(),
  );
});

describe("assertEditable", () => {
  const f = (state: string, verification = "pnpm test") => ({ state, verification }) as unknown as Feature;
  it("allows not_started / blocked", () => {
    expect(codeOf(() => assertEditable(f("not_started"), "other"))).toBeUndefined();
    expect(codeOf(() => assertEditable(f("blocked"), "other"))).toBeUndefined();
  });
  it("active: VERIFICATION_LOCKED when command changes, else INVALID_STATE", () => {
    expect(codeOf(() => assertEditable(f("active"), "other"))).toBe("VERIFICATION_LOCKED");
    expect(codeOf(() => assertEditable(f("active"), "pnpm test"))).toBe("INVALID_STATE");
  });
});

describe("assertNoDependencyCycle", () => {
  const all = [
    { key: "F01", dependsOn: [] as string[] },
    { key: "F02", dependsOn: ["F01"] },
  ];
  it("detects a cycle with its path", () => {
    try {
      assertNoDependencyCycle(all, "F01", ["F02"]);
      expect.unreachable();
    } catch (e) {
      expect((e as HarnessError).code).toBe("VALIDATION");
      expect((e as HarnessError).message).toContain("F01 → F02 → F01");
    }
  });
  it("detects self dependency", () => {
    expect(codeOf(() => assertNoDependencyCycle(all, "F01", ["F01"]))).toBe("VALIDATION");
  });
  it("accepts valid graphs and unknown keys", () => {
    expect(codeOf(() => assertNoDependencyCycle(all, "F03", ["F02", "F99"]))).toBeUndefined();
  });
});

describe("findDebugLines", () => {
  const lines = [
    { file: "a.ts", text: "console.log(1)" },
    { file: "a.md", text: "console.log(1)" },
    { file: "a.py", text: "  print(1)" },
    { file: "a.ts", text: "print(1)" },
    { file: "b.md", text: "TODO: x" },
  ];
  const hits = findDebugLines(lines, DEFAULT_DEBUG_PATTERNS);
  it("respects extensions", () => {
    expect(hits.filter((h) => h.text.startsWith("console.log")).map((h) => h.file)).toEqual(["a.ts"]);
    expect(hits.filter((h) => h.text.includes("print(")).map((h) => h.file)).toEqual(["a.py"]);
    expect(hits.some((h) => h.file === "b.md")).toBe(true);
  });
});

describe("findTraceFiles", () => {
  it("matches globs", () => {
    expect(
      findTraceFiles(["src/AGENTS.md", ".claude/settings.local.json", "README.md", "AGENTS.md"], DEFAULT_TRACE_FILE_GLOBS),
    ).toEqual(["src/AGENTS.md", ".claude/settings.local.json", "AGENTS.md"]);
  });
});

describe("findTraceCommits", () => {
  it("flags AI attribution only", () => {
    const r = findTraceCommits(
      [
        { sha: "1", message: "x\n\nCo-Authored-By: Claude <x>" },
        { sha: "2", message: "y\n\nCo-authored-by: Cursor <y>" },
        { sha: "3", message: "z\n\nCo-authored-by: Jane <z>" },
        { sha: "4", message: "w\n\nGenerated with [Claude Code](u)" },
        { sha: "5", message: "v\n\nMade-with: Cursor" },
      ],
      DEFAULT_TRACE_COMMIT_PATTERNS,
    );
    expect(r.map((x) => x.sha)).toEqual(["1", "2", "4", "5"]);
    expect(r[0]!.line).toBe("Co-Authored-By: Claude <x>");
  });
});

describe("OPERATING_RULES", () => {
  it.each([
    "harness_get_context", "repoRoot", "harness_claim_task", "harness_verify_feature", "harness_run_checks",
    "harness_handoff", "force", "pauseNote", "harness_save_doc", "harness_init", "AGENTS.md", "Co-authored-by",
  ])("mentions %s", (t) => expect(OPERATING_RULES).toContain(t));

  it("names the base of a new branch", () => {
    expect(OPERATING_RULES).toContain("git switch -c feat/<key>-<slug> <main>");
  });

  it("gives loops a stop rule that does not spin while tasks wait for a merge", () => {
    expect(OPERATING_RULES).toContain(
      "stop when `done` is true, or when `nextReady` is empty and you hold no claim (wait for the user to merge)",
    );
    expect(OPERATING_RULES).not.toContain("nothing left to claim");
  });
});

describe("DEFAULT_AGENTS", () => {
  it("has the four keys and no stale references", () => {
    expect(DEFAULT_AGENTS.map((a) => a.key)).toEqual(["planner", "coder", "reviewer", "architect"]);
    for (const a of DEFAULT_AGENTS) {
      expect(a.instructions).not.toContain("docs/superpowers");
      expect(a.instructions).not.toContain("set_feature_passing");
      expect(a.instructions).not.toContain("update_progress");
      expect(a.tools).toBeDefined();
    }
  });

  it("every role that names a skill lists harness_get_skill, which loads it", () => {
    for (const a of DEFAULT_AGENTS) {
      if (/\bsuperpowers:[a-z-]+/.test(a.instructions)) expect(a.tools, a.key).toContain("harness_get_skill");
    }
  });

  it("reviewer dispatches a general-purpose subagent with requesting-code-review's template, not a missing skill", () => {
    const reviewer = DEFAULT_AGENTS.find((a) => a.key === "reviewer")!;
    expect(reviewer.instructions).not.toContain("superpowers:code-reviewer");
    expect(reviewer.instructions).toContain("general-purpose subagent");
    expect(reviewer.instructions).toContain("code-reviewer.md");
    expect(reviewer.tools).toContain("harness_get_skill_file");
  });
});

const KNOWN_TOOLS = new Set<string>(HARNESS_TOOL_NAMES);
const tokens = (s: string) => s.match(/\bharness_[a-z_]+/g) ?? [];

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Production sources: no specs, no generated client, no test helpers. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (dir === SRC && (e.name === "generated" || e.name === "testing")) continue;
      out.push(...productionSources(full));
    } else if (e.name.endsWith(".ts") && !e.name.endsWith(".spec.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("tool name consistency", () => {
  it("has 26 unique tool names", () => {
    expect(HARNESS_TOOL_NAMES).toHaveLength(26);
    expect(KNOWN_TOOLS.size).toBe(26);
  });

  it("every harness_* token in production sources is a real tool", () => {
    const files = productionSources();
    expect(files.some((f) => f.endsWith(path.join("services", "features.ts")))).toBe(true);
    const bad: string[] = [];
    for (const f of files) {
      // Non-tool tokens would be excluded here explicitly; production code has none today.
      for (const t of tokens(readFileSync(f, "utf8"))) {
        if (!KNOWN_TOOLS.has(t)) bad.push(`${path.relative(SRC, f)}: ${t}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("only names real harness tools", () => {
    for (const a of DEFAULT_AGENTS) {
      for (const t of [...tokens(a.instructions), ...(a.tools ?? [])]) expect(KNOWN_TOOLS.has(t), `${a.key}: ${t}`).toBe(true);
    }
    for (const t of tokens(OPERATING_RULES)) expect(KNOWN_TOOLS.has(t), t).toBe(true);
  });
  it("tools include every tool named in instructions", () => {
    for (const a of DEFAULT_AGENTS) {
      for (const t of tokens(a.instructions)) expect(a.tools ?? [], `${a.key}: ${t}`).toContain(t);
    }
  });
});

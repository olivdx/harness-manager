import picomatch from "picomatch";

export type DebugPattern = { pattern: string; extensions?: string[] };

const JS_EXT = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "vue", "svelte"];

export const DEFAULT_DEBUG_PATTERNS: DebugPattern[] = [
  { pattern: "console\\.log\\(", extensions: JS_EXT },
  { pattern: "\\bdebugger\\b", extensions: JS_EXT },
  { pattern: "^\\s*print\\(", extensions: ["py"] },
  { pattern: "\\b(TODO|FIXME)\\b" },
];

export const DEFAULT_TRACE_FILE_GLOBS = [
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/GEMINI.md",
  ".cursorrules",
  ".cursor/**",
  ".claude/**",
  ".github/copilot-instructions.md",
  "docs/superpowers/**",
];

export const DEFAULT_TRACE_COMMIT_PATTERNS = [
  "^co-authored-by:.*(claude|cursor|copilot|anthropic|openai)",
  "generated with \\[claude code\\]",
  "^made-with:.*cursor",
];

function extOf(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const i = base.lastIndexOf(".");
  return i < 0 ? "" : base.slice(i + 1).toLowerCase();
}

export function findDebugLines(
  lines: Array<{ file: string; text: string }>,
  patterns: DebugPattern[],
): Array<{ file: string; text: string; pattern: string }> {
  const compiled = patterns.map((p) => ({ p, re: new RegExp(p.pattern) }));
  const out: Array<{ file: string; text: string; pattern: string }> = [];
  for (const line of lines) {
    const ext = extOf(line.file.replace(/\\/g, "/"));
    for (const { p, re } of compiled) {
      if (p.extensions && !p.extensions.map((e) => e.toLowerCase()).includes(ext)) continue;
      if (re.test(line.text)) out.push({ file: line.file, text: line.text, pattern: p.pattern });
    }
  }
  return out;
}

export function findTraceFiles(files: string[], globs: string[]): string[] {
  const isMatch = picomatch(globs, { dot: true, nocase: true });
  return files.filter((f) => isMatch(f.replace(/\\/g, "/")));
}

export function findTraceCommits(
  commits: Array<{ sha: string; message: string }>,
  patterns: string[],
): Array<{ sha: string; line: string }> {
  const res = patterns.map((p) => new RegExp(p, "im"));
  const out: Array<{ sha: string; line: string }> = [];
  for (const c of commits) {
    for (const raw of c.message.split(/\r?\n/)) {
      const line = raw.trim();
      if (line && res.some((re) => re.test(line))) out.push({ sha: c.sha, line });
    }
  }
  return out;
}

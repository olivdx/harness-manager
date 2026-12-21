import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PROMPTS } from "./prompts.js";
import { renderPromptsDoc } from "./prompts-doc.js";

const lf = (s: string) => s.replace(/\r\n/g, "\n");

describe("docs/HARNESS_PROMPTS.md", () => {
  it("matches the rendered PROMPTS (run `pnpm docs:prompts` after changing prompts.ts)", () => {
    const file = resolve(import.meta.dirname, "../../../docs/HARNESS_PROMPTS.md");
    expect(lf(readFileSync(file, "utf8"))).toBe(lf(renderPromptsDoc()));
  });

  it("documents every prompt", () => {
    const doc = renderPromptsDoc();
    for (const p of PROMPTS) expect(doc).toContain(`## ${p.name}`);
  });
});

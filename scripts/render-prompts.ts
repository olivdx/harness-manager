// Regenerates docs/HARNESS_PROMPTS.md from the MCP prompt definitions.
import { writeFileSync } from "node:fs";
import { renderPromptsDoc } from "../packages/mcp/src/prompts-doc.ts";

writeFileSync(new URL("../docs/HARNESS_PROMPTS.md", import.meta.url), renderPromptsDoc());
console.log("wrote docs/HARNESS_PROMPTS.md");

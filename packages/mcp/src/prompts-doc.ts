import { PROMPTS } from "./prompts.js";

const INTRO = `# Harness prompts

> Generated from \`packages/mcp/src/prompts.ts\` by \`pnpm docs:prompts\`. Do not edit by hand.

The harness MCP server publishes these prompts. Use them from a client that supports MCP prompts:

- **Claude Code:** type \`/mcp__harness__harness-start\` (any prompt name works the same way). Prompts with arguments take them after the name, for example \`/mcp__harness__harness-plan add billing\`.
- **Cursor:** MCP prompts are not always exposed. If your build does not list them, copy the text below into the chat.

The text below is each prompt rendered with its default arguments, for clients without prompt support.
`;

export function renderPromptsDoc(): string {
  const parts = PROMPTS.map((p) => {
    const args = Object.keys(p.args);
    const argLine = args.length ? `Arguments: ${args.map((a) => `\`${a}\``).join(", ")} (optional).\n\n` : "";
    return `## ${p.name}\n\n${p.description}\n\n${argLine}\`\`\`text\n${p.render({})}\n\`\`\`\n`;
  });
  return `${INTRO}\n${parts.join("\n")}`;
}

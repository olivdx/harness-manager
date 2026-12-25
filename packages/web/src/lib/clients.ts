// Names of AI clients, as they send them in MCP's `clientInfo`. Labels the client chose, never an identity.

import type { ClientInfo } from "./api";

/** "claude-code" → "Claude Code", "cursor-vscode" → "Cursor"; any other name as sent; none → "Unknown client". */
export function clientLabel(name: string | null | undefined): string {
  if (!name) return "Unknown client";
  if (name === "claude-code") return "Claude Code";
  if (/^cursor/i.test(name)) return "Cursor";
  return name;
}

/** "Claude Code 2.1.0"; the label alone when the client sent no version. */
export function clientWithVersion(client: ClientInfo | null): string {
  return [clientLabel(client?.name), client?.version].filter(Boolean).join(" ");
}

/** "Claude Code, Cursor": each program once, whatever its versions; "" for none. */
export function clientNames(clients: ClientInfo[]): string {
  return [...new Set(clients.map((c) => clientLabel(c.name)))].join(", ");
}

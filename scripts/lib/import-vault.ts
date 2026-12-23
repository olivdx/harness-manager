// Copies chosen secrets of vault-mcp into the harness. scripts/import-vault.ts reads the file and calls the server.

export const USAGE = "Usage: pnpm secrets:import-vault [<NAME> ... | --all]  (without names: list what the vault has)";

const DESCRIPTION = "Imported from vault-mcp";

export interface ImportedSecret {
  name: string;
  description: string;
  value: string;
}

export interface ImportVaultOptions {
  /** Which entries to import; null only lists them. */
  names: string[] | "all" | null;
  entries: Array<{ name: string; value: string }>;
  /** Names the harness already has: never overwritten. */
  existing: string[];
  /** Saves one secret in the harness; throws when it was not saved. */
  post(e: ImportedSecret): Promise<void>;
  /** Gets every line of output. No line ever holds a value. */
  log(line: string): void;
}

/** `--all`, names, or nothing (null names: list only); null when the arguments make no sense. */
export function parseImportArgs(argv: string[]): { names: string[] | "all" | null } | null {
  const args = argv.filter((a) => a !== "--"); // pnpm passes it on
  if (args.length === 0) return { names: null };
  if (args.length === 1 && args[0] === "--all") return { names: "all" };
  return args.some((a) => a.startsWith("-")) ? null : { names: args };
}

/** Lists or imports the entries; resolves with the process exit code. */
export async function importVault(o: ImportVaultOptions): Promise<number> {
  const { names, entries, log } = o;
  const existing = new Set(o.existing);

  if (names === null) {
    if (entries.length === 0) {
      log("The vault has no secrets.");
      return 0;
    }
    log("Secrets in the vault:");
    for (const { name } of entries) log(`  ${name}${existing.has(name) ? " (already in the harness)" : ""}`);
    log("Nothing was imported. To import, name the ones you want, or use --all:");
    log(`  pnpm secrets:import-vault ${entries[0]!.name}`);
    log("  pnpm secrets:import-vault --all");
    return 0;
  }

  if (names !== "all") {
    const known = new Set(entries.map((e) => e.name));
    const unknown = names.filter((n) => !known.has(n));
    if (unknown.length > 0) {
      log(`Not in the vault: ${unknown.join(", ")}. Nothing was imported.`);
      return 1;
    }
  }

  const chosen = names === "all" ? entries : entries.filter((e) => names.includes(e.name));
  let imported = 0;
  let failed = 0;
  for (const { name, value } of chosen) {
    if (existing.has(name)) {
      log(`skipped ${name}: already in the harness`);
      continue;
    }
    try {
      await o.post({ name, description: DESCRIPTION, value });
      imported++;
      log(`imported ${name}`);
    } catch (e) {
      failed++;
      log(`failed ${name}: ${reason(e, value)}`);
    }
  }
  log(`${imported} imported, ${chosen.length - imported - failed} skipped, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/** The error's message, unless it quotes the value or one of its lines. */
function reason(e: unknown, value: string): string {
  const message = e instanceof Error ? e.message : String(e);
  const parts = value.split(/[\r\n]+/).map((p) => p.trim());
  return parts.some((p) => p !== "" && message.includes(p)) ? "(reason withheld: it quotes the value)" : message;
}

import { parseDocument } from "yaml";

/**
 * The entries of a vault-mcp `secrets.yaml`: the top-level `secrets:` map of names to text.
 * Anything else throws. The YAML library's own errors and warnings quote the file, so they are never
 * passed on, not even as a `cause`: messages hold only line numbers and names.
 */
export function parseVaultFile(text: string): Array<{ name: string; value: string }> {
  const secrets = readSecretsMap(text);
  const entries: Array<{ name: string; value: string }> = [];
  const notText: string[] = [];
  for (const [name, value] of secrets) {
    if (typeof name !== "string") throw new Error('A name in the "secrets:" map of the vault file is not text.');
    if (typeof value === "string") entries.push({ name, value });
    else notText.push(name);
  }
  if (notText.length > 0) {
    // YAML turns 0123 into 123: what was meant is no longer known.
    throw new Error(
      `These values in the vault file are not text: ${notText.join(", ")}. YAML may have changed them; put them in quotes in the vault file and try again.`,
    );
  }
  return entries;
}

function readSecretsMap(text: string): Map<unknown, unknown> {
  const doc = parseDocument(text);
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) throw invalidYaml(problem.linePos?.[0].line);
  let root: unknown;
  try {
    root = doc.toJS({ mapAsMap: true });
  } catch {
    throw invalidYaml(); // for example an alias without its anchor
  }
  const secrets = root instanceof Map ? (root.get("secrets") as unknown) : undefined;
  if (!(secrets instanceof Map)) throw new Error('The vault file has no top-level "secrets:" map of names to values.');
  return secrets;
}

function invalidYaml(line?: number): Error {
  const where = line === undefined ? "" : ` (line ${line})`;
  return new Error(`The vault file is not valid YAML${where}. The details are withheld because they may quote a value.`);
}

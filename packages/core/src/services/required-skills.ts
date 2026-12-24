import { HarnessError } from "../errors.js";
import type { PrismaClient } from "../generated/prisma/client.js";

/** Stored JSON as a list of unique skill keys. */
export function skillKeys(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : [];
}

async function installedKeys(prisma: PrismaClient, keys: string[]): Promise<Set<string>> {
  const rows = await prisma.skill.findMany({ where: { key: { in: keys } }, select: { key: true } });
  return new Set(rows.map((r) => r.key));
}

/** The error for a skill key that is not installed, suggesting installed skills with the same name. */
export async function skillNotFound(prisma: PrismaClient, key: string): Promise<HarnessError> {
  const suffix = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
  const similar = await prisma.skill.findMany({ where: { name: suffix }, select: { key: true }, orderBy: { key: "asc" } });
  return new HarnessError({
    code: "NOT_FOUND",
    error: `Skill "${key}" not found`,
    why: "No installed skill has that name.",
    fix:
      similar.length > 0
        ? `Did you mean ${similar.map((s) => `"${s.key}"`).join(" or ")}? Skill names are "<source>:<skill>".`
        : 'Use a name from the installed skills (names are "<source>:<skill>"); harness_search_skills finds them.',
  });
}

/** Throws NOT_FOUND naming the first key that is not installed, with similar names. */
export async function assertInstalled(prisma: PrismaClient, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const installed = await installedKeys(prisma, keys);
  const unknown = keys.find((k) => !installed.has(k));
  if (unknown !== undefined) throw await skillNotFound(prisma, unknown);
}

/** Splits required keys by what this session still has to load; uninstalled keys are not `missing`. */
export async function checkLoaded(
  prisma: PrismaClient,
  sessionId: string,
  required: string[],
): Promise<{ missing: string[]; uninstalled: string[] }> {
  if (required.length === 0) return { missing: [], uninstalled: [] };
  const [installed, events] = await Promise.all([
    installedKeys(prisma, required),
    prisma.sessionEvent.findMany({
      where: { sessionId, kind: "tool_call", name: "harness_get_skill", ok: true },
      select: { input: true },
    }),
  ]);
  const loaded = new Set(events.map((e) => (e.input as { name?: unknown } | null)?.name));
  return {
    missing: required.filter((k) => installed.has(k) && !loaded.has(k)),
    uninstalled: required.filter((k) => !installed.has(k)),
  };
}

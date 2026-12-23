/** True when `err` is a Prisma P2025: the row to change does not exist. */
export function isMissingRow(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "P2025";
}

/** True when `err` is a Prisma P2002 unique violation, optionally restricted to a column name. */
export function isUniqueViolation(err: unknown, field?: string): boolean {
  const e = err as {
    code?: string;
    meta?: {
      target?: unknown;
      driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } };
    };
  } | null;
  if (!e || e.code !== "P2002") return false;
  if (!field) return true;
  const raw = e.meta?.driverAdapterError?.cause?.constraint?.fields ?? e.meta?.target;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  // The adapter reports field names with literal double quotes, e.g. '"worktreePath"'.
  return list.some((f) => typeof f === "string" && f.replace(/"/g, "") === field);
}

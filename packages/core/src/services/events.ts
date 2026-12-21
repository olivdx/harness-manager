import type { EventKind, Prisma, PrismaClient } from "../generated/prisma/client.js";

const MAX_JSON = 4096;

function clip(v: unknown): Prisma.InputJsonValue | undefined {
  if (v === undefined) return undefined;
  let s: string | undefined;
  try {
    s = JSON.stringify(v);
  } catch {
    return { truncated: true, preview: String(v).slice(0, MAX_JSON) };
  }
  if (s === undefined) return undefined;
  if (s.length > MAX_JSON) return { truncated: true, preview: s.slice(0, MAX_JSON) };
  return JSON.parse(s) as Prisma.InputJsonValue;
}

/** Never throws: auditing must not break a tool call. */
export async function recordEvent(
  prisma: PrismaClient,
  sessionId: string,
  e: { kind: EventKind; name: string; input?: unknown; output?: unknown; ok: boolean; durationMs?: number },
): Promise<void> {
  try {
    await prisma.sessionEvent.create({
      data: {
        sessionId,
        kind: e.kind,
        name: e.name,
        input: clip(e.input),
        output: clip(e.output),
        ok: e.ok,
        durationMs: e.durationMs === undefined ? undefined : Math.round(e.durationMs),
      },
    });
  } catch {
    // swallowed on purpose: stdout/stderr noise matters for an MCP stdio server
  }
}

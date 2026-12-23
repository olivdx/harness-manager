import { z } from "zod";
import { findSecret, HarnessError, recordEvent, withDbErrors } from "@harness/core";
import type { ToolContext, ToolDef, ToolResult } from "./types.js";

export type { ToolContext, ToolDef, ToolOutcome, ToolResult } from "./types.js";

const PROGRESS_INTERVAL_MS = 10_000;

const text = (t: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

function validationText(name: string, issues: z.ZodIssue[]): string {
  const why = issues.map((i) => `${i.path.length > 0 ? i.path.join(".") : "(input)"}: ${i.message}`).join("; ");
  return new HarnessError({
    code: "VALIDATION",
    error: `Invalid input for ${name}`,
    why,
    fix: `Fix the listed fields and call ${name} again.`,
  }).toAgentText();
}

/** The secret whose value is in `args`, else null; also null when secrets cannot be loaded. */
async function secretIn(args: Record<string, unknown>, ctx: ToolContext): Promise<string | null> {
  const { repoRoot: _repoRoot, ...rest } = args;
  if (Object.keys(rest).length === 0) return null;
  try {
    return findSecret(rest, await ctx.harness.secrets.values());
  } catch {
    return null;
  }
}

export async function invokeTool(defs: ToolDef[], name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
  const def = defs.find((d) => d.name === name);
  if (!def) {
    return text(
      new HarnessError({
        code: "VALIDATION",
        error: `Unknown tool ${name}`,
        why: `${name} is not a harness tool.`,
        fix: `Call one of: ${defs.map((d) => d.name).join(", ")}.`,
      }).toAgentText(),
      true,
    );
  }

  const input = rawArgs ?? {};
  const parsed = z.object(def.input).strict().safeParse(input);
  if (!parsed.success) return text(validationText(name, parsed.error.issues), true);
  const args = parsed.data as Record<string, unknown>;
  if (def.refine) {
    const { repoRoot: _repoRoot, ...rest } = args;
    const refined = def.refine.safeParse(rest);
    if (!refined.success) return text(validationText(name, refined.error.issues), true);
  }

  // What tools receive is stored and shown on the dashboard: features, docs, notes, handoffs, events.
  const secret = await secretIn(args, ctx);
  if (secret) {
    return text(
      new HarnessError({
        code: "VALIDATION",
        error: `The input contains the value of secret ${secret}`,
        why: "The harness stores what tools receive, and a secret's value must not be stored outside the Secrets page.",
        fix: `Call ${name} again without the value: write the name ${secret} instead, and let a command read the value from an environment variable.`,
      }).toAgentText(),
      true,
    );
  }

  let sessionId: string | undefined;
  const scoped: ToolContext = {
    ...ctx,
    session: (id) => {
      sessionId = id;
      ctx.session?.(id);
    },
  };

  const started = Date.now();
  const timer = setInterval(() => {
    void Promise.resolve()
      .then(() => ctx.reportProgress("still working"))
      .catch(() => {});
  }, PROGRESS_INTERVAL_MS);

  let result: ToolResult;
  let ok = true;
  let failure: { code: string; error: string } | undefined;
  try {
    const outcome = await withDbErrors(() => def.handler(args, scoped));
    if (outcome.sessionId) sessionId = outcome.sessionId;
    result = text(JSON.stringify(outcome.data ?? null, null, 2));
  } catch (e) {
    ok = false;
    failure =
      e instanceof HarnessError
        ? { code: e.code, error: e.error }
        : { code: "INTERNAL", error: e instanceof Error ? e.message : String(e) };
    if (!(e instanceof HarnessError)) console.error(`harness-mcp: internal error in ${name}:`, e instanceof Error ? (e.stack ?? e.message) : e);
    result =
      e instanceof HarnessError
        ? text(e.toAgentText(), true)
        : text(
            `ERROR: internal error\nWHY: ${e instanceof Error ? e.message : String(e)}\nFIX: retry; if it persists check the harness server log (logs/harness-server.log) or, for the stdio fallback, the client's MCP output`,
            true,
          );
  } finally {
    clearInterval(timer);
  }

  if (sessionId) {
    const { repoRoot: _r, ...eventInput } = args;
    await recordEvent(ctx.harness.prisma, sessionId, {
      kind: "tool_call",
      name,
      input: eventInput,
      output: failure ? { ok: false, ...failure } : { ok },
      ok,
      durationMs: Date.now() - started,
    });
  }
  return result;
}

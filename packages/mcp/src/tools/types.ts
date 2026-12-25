import type { z } from "zod";
import type { Harness, Machine } from "@harness/core";

export interface ToolContext {
  harness: Harness;
  /** The machine the calling client works on. */
  machine: Machine;
  resolveRepoRoot(arg: string | undefined): Promise<string>;
  /** No-op when the request carries no progressToken. */
  reportProgress(message: string): Promise<void>;
  /** Handlers call this as soon as they know the session, so the tool_call event is recorded even on failure. */
  session?(id: string): void;
}

export interface ToolOutcome {
  data: unknown;
  sessionId?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  /** Plain shape (every tool also accepts `repoRoot`); refined schemas have no `.shape`, so pass `refine` too. */
  input: z.ZodRawShape;
  /** Refined schema re-checked after the strict parse, with `repoRoot` removed. */
  refine?: z.ZodTypeAny;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler(args: any, ctx: ToolContext): Promise<ToolOutcome>;
}

export type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

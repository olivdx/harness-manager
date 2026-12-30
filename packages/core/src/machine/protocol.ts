import { z } from "zod";
import { HarnessError, type ErrorCode } from "../errors.js";
import type { ExecResult } from "../runner/exec.js";
import type { Machine, MachineOps } from "./types.js";

/**
 * Changes only when the operations below change so that an older plug cannot work with the centre. An added
 * operation that the centre can do without, like worktreeProgress, does not change it; nor do new tools and rules.
 */
export const PROTOCOL_VERSION = 1;
/** The request the centre sends a plug to have one operation done on the plug's machine. */
export const MACHINE_METHOD = "harness/machine";
/** What a plug says about itself on every request to the centre. */
export const HEADERS = { protocol: "x-harness-protocol", maxParallel: "x-harness-max-parallel" } as const;

const OP_TIMEOUT_MS = 60_000;
/** What a command gets on top of its own timeout, which its machine enforces. */
const EXEC_GRACE_SEC = 30;

interface Op<A, R> {
  args: z.ZodType<A, z.ZodTypeDef, unknown>;
  result: z.ZodType<R, z.ZodTypeDef, unknown>;
  run(ops: MachineOps, args: A, signal: AbortSignal): Promise<R>;
}

function op<S extends z.ZodRawShape, R>(
  shape: S,
  result: Op<unknown, R>["result"],
  run: Op<z.infer<z.ZodObject<S>>, R>["run"],
): Op<z.infer<z.ZodObject<S>>, R> {
  return { args: z.object(shape) as unknown as Op<z.infer<z.ZodObject<S>>, R>["args"], result, run };
}

const text = z.string();
const cwd = { cwd: text };
const skill = { source: text, skill: text };
/** JSON has no undefined: an operation without a result answers without a value. */
const nothing = z.undefined() as z.ZodType<void, z.ZodTypeDef, unknown>;

const OPS = {
  inspectWorktree: op(
    { repoRoot: text },
    z.object({
      worktreePath: text,
      mainCheckoutPath: text,
      rootCommit: text,
      branch: text.nullable(),
      headSha: text,
      remoteUrl: text.nullable(),
    }),
    (o, a) => o.inspectWorktree(a.repoRoot),
  ),
  worktreeExists: op({ worktreePath: text }, z.boolean(), (o, a) => o.worktreeExists(a.worktreePath)),
  headOf: op(cwd, text, (o, a) => o.headOf(a.cwd)),
  currentBranch: op(cwd, text.nullable(), (o, a) => o.currentBranch(a.cwd)),
  isDirty: op(cwd, z.boolean(), (o, a) => o.isDirty(a.cwd)),
  detectMainBranch: op({ ...cwd, override: text.nullable() }, text, (o, a) => o.detectMainBranch(a.cwd, a.override)),
  resolveMain: op({ ...cwd, main: text }, text.nullable(), (o, a) => o.resolveMain(a.cwd, a.main)),
  isAncestor: op({ ...cwd, commit: text, ref: text }, z.boolean(), (o, a) => o.isAncestor(a.cwd, a.commit, a.ref)),
  mergeBase: op({ ...cwd, a: text, b: text }, text.nullable(), (o, a) => o.mergeBase(a.cwd, a.a, a.b)),
  diffStat: op(
    { ...cwd, base: text, head: text },
    z.object({ files: z.number(), insertions: z.number(), deletions: z.number() }),
    (o, a) => o.diffStat(a.cwd, a.base, a.head),
  ),
  addedLines: op({ ...cwd, from: text, to: text }, z.array(z.object({ file: text, text })), (o, a) =>
    o.addedLines(a.cwd, a.from, a.to),
  ),
  commitMessages: op(
    { ...cwd, from: text, to: text, opts: z.object({ exclude: z.array(text).optional(), noMerges: z.boolean().optional() }).optional() },
    z.array(z.object({ sha: text, message: text })),
    (o, a) => o.commitMessages(a.cwd, a.from, a.to, a.opts),
  ),
  trackedFiles: op(cwd, z.array(text), (o, a) => o.trackedFiles(a.cwd)),
  worktreeProgress: op(
    { ...cwd, main: text },
    z.object({ commits: z.number(), files: z.number(), changedMsAgo: z.number().nullable() }),
    (o, a) => o.worktreeProgress(a.cwd, a.main),
  ),
  exec: op(
    { command: text, ...cwd, shell: text.nullable(), timeoutSec: z.number().positive() },
    z.object({
      exitCode: z.number().nullable(),
      timedOut: z.boolean(),
      aborted: z.boolean(),
      durationMs: z.number(),
      stdoutTail: text,
      stderrTail: text,
    }),
    (o, a, signal) => o.exec(a, signal),
  ),
  skillTrees: op({}, z.record(text), (o) => o.skillTrees()),
  writeSkill: op(
    { ...skill, files: z.array(z.object({ path: text, contentBase64: text })), treeSha: text },
    nothing,
    (o, a) => o.writeSkill(a.source, a.skill, a.files, a.treeSha),
  ),
  removeSkill: op(skill, nothing, (o, a) => o.removeSkill(a.source, a.skill)),
  skillPath: op({ ...skill, file: text.optional() }, text, (o, a) => o.skillPath(a.source, a.skill, a.file)),
} satisfies { [K in keyof MachineOps]: unknown };

type OpName = keyof typeof OPS;
type ArgsOf<K extends OpName> = (typeof OPS)[K] extends Op<infer A, unknown> ? A : never;
type ResultOf<K extends OpName> = (typeof OPS)[K] extends Op<never, infer R> ? R : never;

const Params = z.object({ op: z.enum(Object.keys(OPS) as [OpName, ...OpName[]]), args: z.unknown() });
const Failure = z.object({ harnessError: z.object({ code: text, error: text, why: text, fix: text }) });

/**
 * Plug side: validates { op, args } and runs it. Answers { value }, or { harnessError } for a HarnessError;
 * any other error rejects.
 */
export function serveOps(ops: MachineOps): (params: unknown, signal: AbortSignal) => Promise<unknown> {
  return async (params, signal) => {
    try {
      const { op: name, args } = parse(Params, params, "machine operation");
      const { args: schema, run } = OPS[name] as Op<unknown, unknown>;
      return { value: await run(ops, parse(schema, args, `arguments of ${name}`), signal) };
    } catch (e) {
      if (!(e instanceof HarnessError)) throw e;
      return { harnessError: { code: e.code, error: e.error, why: e.why, fix: e.fix } };
    }
  };
}

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new HarnessError({
    code: "VALIDATION",
    error: `Invalid ${what}`,
    why: r.error.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; "),
    fix: "Update harness-mcp on this machine so that it matches the centre.",
  });
}

export function machineDisconnected(name: string, why: string): HarnessError {
  return new HarnessError({
    code: "MACHINE_DISCONNECTED",
    error: `The connection to ${name} was lost`,
    why,
    fix: "Reconnect harness-mcp on that machine, then call harness_get_context and try again.",
  });
}

/** Centre side: a machine whose operations go through `request`, which delivers one MACHINE_METHOD request. */
export function createRemoteMachine(o: {
  id: string;
  name: string;
  maxParallelRuns: number;
  request(params: unknown, opts: { timeout: number; signal?: AbortSignal }): Promise<unknown>;
  closed: AbortSignal;
}): Machine {
  const { closed } = o;

  /** A request to a client that is gone never fails by itself, so `closed` and `signal` settle this at once. */
  async function call<K extends OpName>(name: K, args: ArgsOf<K>, timeout = OP_TIMEOUT_MS, signal?: AbortSignal): Promise<ResultOf<K>> {
    const lost = () => machineDisconnected(o.name, "The machine closed its connection, or was silent for too long.");
    if (closed.aborted) throw lost();
    signal?.throwIfAborted();
    // One signal per request: the SDK never removes its listener from the signal it gets.
    const stop = new AbortController();
    let onClosed!: () => void;
    let onAbort!: () => void;
    const stopped = new Promise<never>((_resolve, reject) => {
      onClosed = () => {
        reject(lost());
        stop.abort();
      };
      onAbort = () => {
        reject(signal?.reason);
        stop.abort();
      };
    });
    closed.addEventListener("abort", onClosed);
    signal?.addEventListener("abort", onAbort);
    try {
      const answer = await Promise.race([o.request({ op: name, args }, { timeout, signal: stop.signal }), stopped]);
      const failed = Failure.safeParse(answer);
      if (failed.success) {
        const { code, ...rest } = failed.data.harnessError;
        throw new HarnessError({ code: code as ErrorCode, ...rest });
      }
      const value = (answer as { value?: unknown } | null | undefined)?.value;
      return parse(OPS[name].result as unknown as Op<unknown, ResultOf<K>>["result"], value, `answer of ${o.name} to ${name}`);
    } finally {
      closed.removeEventListener("abort", onClosed);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function exec(req: Parameters<MachineOps["exec"]>[0], signal?: AbortSignal): Promise<ExecResult> {
    const start = Date.now();
    const { command, cwd, shell, timeoutSec } = req;
    try {
      return await call("exec", { command, cwd, shell, timeoutSec }, (timeoutSec + EXEC_GRACE_SEC) * 1000, signal);
    } catch (e) {
      if (!signal?.aborted || closed.aborted) throw e;
      return { exitCode: null, timedOut: false, aborted: true, durationMs: Date.now() - start, stdoutTail: "", stderrTail: "" };
    }
  }

  return {
    id: o.id,
    name: o.name,
    maxParallelRuns: o.maxParallelRuns,
    closed,
    ops: {
      inspectWorktree: (repoRoot) => call("inspectWorktree", { repoRoot }),
      worktreeExists: (worktreePath) => call("worktreeExists", { worktreePath }),
      headOf: (cwd) => call("headOf", { cwd }),
      currentBranch: (cwd) => call("currentBranch", { cwd }),
      isDirty: (cwd) => call("isDirty", { cwd }),
      detectMainBranch: (cwd, override) => call("detectMainBranch", { cwd, override }),
      resolveMain: (cwd, main) => call("resolveMain", { cwd, main }),
      isAncestor: (cwd, commit, ref) => call("isAncestor", { cwd, commit, ref }),
      mergeBase: (cwd, a, b) => call("mergeBase", { cwd, a, b }),
      diffStat: (cwd, base, head) => call("diffStat", { cwd, base, head }),
      addedLines: (cwd, from, to) => call("addedLines", { cwd, from, to }),
      commitMessages: (cwd, from, to, opts) => call("commitMessages", { cwd, from, to, opts }),
      trackedFiles: (cwd) => call("trackedFiles", { cwd }),
      worktreeProgress: (cwd, main) => call("worktreeProgress", { cwd, main }),
      exec,
      skillTrees: () => call("skillTrees", {}),
      writeSkill: (source, skill, files, treeSha) => call("writeSkill", { source, skill, files, treeSha }),
      removeSkill: (source, skill) => call("removeSkill", { source, skill }),
      skillPath: (source, skill, file) => call("skillPath", { source, skill, file }),
    },
  };
}

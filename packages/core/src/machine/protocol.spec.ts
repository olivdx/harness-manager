import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { HarnessError } from "../errors.js";
import type { ExecResult } from "../runner/exec.js";
import { createRemoteMachine, serveOps } from "./protocol.js";
import type { ExecRequest, MachineOps } from "./types.js";

const DONE: ExecResult = { exitCode: 0, timedOut: false, aborted: false, durationMs: 5, stdoutTail: "out", stderrTail: "" };
const EXEC: ExecRequest = { command: "x", cwd: "/w", shell: null, timeoutSec: 100 };
const never = () => new Promise<never>(() => {});

const opsWith = (o: Partial<MachineOps>) => o as MachineOps;
const served = (o: Partial<MachineOps>, params: unknown) => serveOps(opsWith(o))(params, new AbortController().signal);

type Request = Parameters<typeof createRemoteMachine>[0]["request"];
function remote(request: Request) {
  const connection = new AbortController();
  const machine = createRemoteMachine({ id: "m1", name: "laptop", maxParallelRuns: 3, request, closed: connection.signal });
  return { machine, connection };
}
/** A machine whose operations are `o`, with every message passed as JSON. */
const over = (o: Partial<MachineOps>) =>
  remote(async (params, { signal }) => {
    const answer = await serveOps(opsWith(o))(JSON.parse(JSON.stringify(params)), signal ?? new AbortController().signal);
    return JSON.parse(JSON.stringify(answer));
  });
async function failure(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => expect.unreachable("it should have failed"),
    (e: unknown) => e,
  );
}

describe("serveOps", () => {
  it.each([["runGit"], ["constructor"], ["__proto__"], [""], [7], [undefined]])("refuses the unknown operation %s", async (op) => {
    expect(await served({}, { op, args: { cwd: "/w" } })).toEqual({
      harnessError: expect.objectContaining({ code: "VALIDATION", fix: expect.any(String) }),
    });
  });

  it("refuses malformed arguments without running anything", async () => {
    const headOf = vi.fn();
    const exec = vi.fn();
    for (const params of [
      undefined,
      { op: "headOf" },
      { op: "headOf", args: { cwd: 5 } },
      { op: "headOf", args: ["/w"] },
      { op: "exec", args: { ...EXEC, timeoutSec: "100" } },
      { op: "exec", args: { ...EXEC, timeoutSec: -1 } },
    ]) {
      expect(await served({ headOf, exec }, params)).toEqual({ harnessError: expect.objectContaining({ code: "VALIDATION" }) });
    }
    expect(headOf).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("a remote machine", () => {
  it("has the identity it was given", () => {
    const { machine, connection } = over({});
    expect(machine).toMatchObject({ id: "m1", name: "laptop", maxParallelRuns: 3 });
    expect(machine.closed).toBe(connection.signal);
  });

  it("passes paths, optional arguments and results unchanged", async () => {
    const commitMessages = vi.fn(async () => [{ sha: "s", message: "m" }]);
    const removeSkill = vi.fn(async () => undefined);
    const currentBranch = vi.fn(async () => null);
    const { ops } = over({ commitMessages, removeSkill, currentBranch }).machine;
    const cwd = "/home/x/dự án b\\c";
    expect(await ops.commitMessages(cwd, "a", "b", { noMerges: true })).toEqual([{ sha: "s", message: "m" }]);
    expect(commitMessages).toHaveBeenCalledWith(cwd, "a", "b", { noMerges: true });
    expect(await ops.currentBranch(cwd)).toBeNull();
    expect(await ops.removeSkill("kit", "alpha")).toBeUndefined();
  });

  it("gives a HarnessError back with its code and fix, and any other error as an error", async () => {
    const wrong = new HarnessError({ code: "NOT_A_GIT_REPO", error: "e", why: "w", fix: "f" });
    const { ops } = over({
      headOf: async () => {
        throw wrong;
      },
      isDirty: async () => {
        throw new Error("git exploded");
      },
    }).machine;
    const e = await failure(ops.headOf("/w"));
    expect(e).toBeInstanceOf(HarnessError);
    expect(e).toMatchObject({ code: "NOT_A_GIT_REPO", error: "e", why: "w", fix: "f" });
    expect(await failure(ops.isDirty("/w"))).toMatchObject({ message: expect.stringContaining("git exploded") });
  });

  it("refuses an answer of the wrong shape", async () => {
    for (const answer of [undefined, {}, { value: 5 }, { harnessError: "x" }]) {
      expect(await failure(remote(async () => answer).machine.ops.headOf("/w"))).toBeInstanceOf(Error);
    }
  });

  it("waits 60 s for git and skills, and 30 s more than its own timeout for a command", async () => {
    const waits: number[] = [];
    const { ops } = remote(async (_params, { timeout }) => {
      waits.push(timeout);
      return { value: waits.length === 3 ? DONE : waits.length === 2 ? {} : "sha" };
    }).machine;
    await ops.headOf("/w");
    await ops.skillTrees();
    await ops.exec(EXEC);
    expect(waits).toEqual([60_000, 60_000, 130_000]);
  });

  it("rejects at once when the connection closes, and from then on", async () => {
    let sent: AbortSignal | undefined;
    const request = vi.fn((_p: unknown, o: { signal?: AbortSignal }) => {
      sent = o.signal;
      return never();
    });
    const { machine, connection } = remote(request);
    const head = failure(machine.ops.headOf("/w"));
    const exec = failure(machine.ops.exec(EXEC, new AbortController().signal));
    connection.abort();
    for (const e of [await head, await exec, await failure(machine.ops.isDirty("/w"))]) {
      expect(e).toMatchObject({ code: "MACHINE_DISCONNECTED", error: expect.stringContaining("laptop") });
    }
    expect(sent?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("resolves an aborted command at once and tells the machine to stop it", async () => {
    let sent: AbortSignal | undefined;
    const { ops } = remote((_p, o) => {
      sent = o.signal;
      return never();
    }).machine;
    const abort = new AbortController();
    const running = ops.exec(EXEC, abort.signal);
    abort.abort();
    expect(await running).toMatchObject({ exitCode: null, aborted: true, timedOut: false, stdoutTail: "", stderrTail: "" });
    expect(sent?.aborted).toBe(true);
    expect(await ops.exec(EXEC, abort.signal)).toMatchObject({ exitCode: null, aborted: true });
  });

  it("leaves nothing behind on the connection after an operation", async () => {
    const { machine, connection } = over({ headOf: async () => "sha", exec: async () => DONE });
    const abort = new AbortController();
    await machine.ops.headOf("/w");
    await machine.ops.exec(EXEC, abort.signal);
    expect(getEventListeners(connection.signal, "abort")).toHaveLength(0);
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
  });
});

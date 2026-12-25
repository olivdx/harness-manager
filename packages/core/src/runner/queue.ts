import pg from "pg";
import { splitDatabaseUrl } from "../db/client.js";

export interface SlotRequest {
  /** Every lock and the limit are per machine: they protect its CPUs, ports and worktrees. */
  machineId: string;
  repoId: string;
  worktreePath: string;
  exclusive: boolean;
  maxParallel: number;
  /** Delay between acquisition attempts. Default 500. */
  pollMs?: number;
  /** Aborting stops waiting: the promise rejects with an AbortError and the connection is closed. */
  signal?: AbortSignal;
}

function abortError(): Error {
  const e = new Error("slot request aborted");
  e.name = "AbortError";
  return e;
}

export interface Slot {
  /** pg backend pid of the dedicated slot connection. */
  readonly backendPid: number;
  release(): Promise<void>;
}

/**
 * Cross-process gate on Postgres advisory locks. Locks live on a dedicated connection kept for the
 * slot's lifetime; closing it (or the owning process dying) releases everything.
 */
export async function acquireSlot(connectionString: string, req: SlotRequest): Promise<Slot> {
  const { connectionString: cs, schema } = splitDatabaseUrl(connectionString);
  const ns = schema ?? "public";
  const pollMs = req.pollMs ?? 500;
  const maxParallel = Math.max(1, Math.floor(req.maxParallel) || 1);
  if (req.signal?.aborted) throw abortError();

  const client = new pg.Client({ connectionString: cs });
  let clientError: Error | undefined;
  let onFatal: ((e: Error) => void) | undefined;
  // A terminated backend emits 'error'; unhandled it would crash the process.
  client.on("error", (e) => {
    clientError = e;
    onFatal?.(e);
  });
  await client.connect();

  const closeQuietly = async () => {
    try {
      await client.end();
    } catch {
      // already dead
    }
  };

  const tryLock = async (sql: string, params: unknown[]): Promise<boolean> => {
    const res = await client.query<{ ok: boolean }>(sql, params);
    return res.rows[0]?.ok === true;
  };

  const scope = `hm:${ns}:${req.machineId}`;
  const wtKey = `${scope}:wt:${req.worktreePath}`;
  const repoKey = `${scope}:repo:${req.repoId}`;
  const intentKey = `${scope}:intent:${req.repoId}`;
  const slotKey = `${scope}:slot`;

  // Writer intent: a waiting exclusive request holds it across polls so new shared requests
  // back off and the repo can drain. Every lock stays a try-lock, so there is no deadlock.
  let holdsIntent = false;

  try {
    for (;;) {
      if (clientError) throw clientError;
      if (req.signal?.aborted) throw abortError();
      const taken: Array<{ sql: string; params: unknown[] }> = [];
      attempt: {
        if (req.exclusive) {
          if (!holdsIntent) {
            if (!(await tryLock("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [intentKey]))) break attempt;
            holdsIntent = true;
          }
        } else if (await tryLock("SELECT pg_try_advisory_lock_shared(hashtext($1)) AS ok", [intentKey])) {
          await client.query("SELECT pg_advisory_unlock_shared(hashtext($1))", [intentKey]);
        } else {
          break attempt;
        }
        if (!(await tryLock("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [wtKey]))) break attempt;
        taken.push({ sql: "SELECT pg_advisory_unlock(hashtext($1))", params: [wtKey] });
        const repoLock = req.exclusive
          ? ["SELECT pg_try_advisory_lock(hashtext($1)) AS ok", "SELECT pg_advisory_unlock(hashtext($1))"]
          : ["SELECT pg_try_advisory_lock_shared(hashtext($1)) AS ok", "SELECT pg_advisory_unlock_shared(hashtext($1))"];
        if (!(await tryLock(repoLock[0]!, [repoKey]))) break attempt;
        taken.push({ sql: repoLock[1]!, params: [repoKey] });
        for (let i = 0; i < maxParallel; i++) {
          if (await tryLock("SELECT pg_try_advisory_lock(hashtext($1), $2::int) AS ok", [slotKey, i])) {
            if (holdsIntent) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [intentKey]);
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            const backendPid = Number(pidRes.rows[0]!.pid);
            let released = false;
            return {
              backendPid,
              async release() {
                if (released) return;
                released = true;
                await closeQuietly();
              },
            };
          }
        }
      }
      for (const t of taken.reverse()) {
        await client.query(t.sql, t.params);
      }
      // Sleep, but wake early (and reject) if the connection dies or the request is aborted meanwhile.
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          onFatal = undefined;
          req.signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          done();
          reject(abortError());
        };
        const timer = setTimeout(() => {
          done();
          resolve();
        }, pollMs);
        onFatal = (e) => {
          done();
          reject(e);
        };
        req.signal?.addEventListener("abort", onAbort, { once: true });
        if (req.signal?.aborted) onAbort();
      });
    }
  } catch (e) {
    await closeQuietly();
    throw e;
  }
}

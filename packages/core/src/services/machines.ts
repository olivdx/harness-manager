import { createHash, randomBytes } from "node:crypto";
import { HarnessError } from "../errors.js";
import type { FeatureState, Prisma } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { LOCAL_MACHINE_ID, type Machine } from "../machine/index.js";
import { MachineNameSchema, parseInput } from "../schemas/index.js";
import { isUniqueViolation } from "./db-errors.js";
import { recordEvent } from "./events.js";
import { CLEAR_CLAIM } from "./features.js";
import { LOCK_WAIT, lockToRevoke, machineRevoked } from "./revocation.js";

/** A machine as lists show it: never its key or the key's hash. */
export interface MachineView {
  id: string;
  name: string;
  hasKey: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  connected: boolean;
  /** Tasks claimed from this machine and not merged yet, by repo name and key. */
  holding: Array<{ repo: string; key: string; state: FeatureState }>;
}

interface Connection {
  machine: Machine;
  close: (reason: string) => void;
  keyed: boolean;
}

const VIEW = {
  claims: {
    select: { key: true, state: true, repo: { select: { name: true } } },
    orderBy: [{ repo: { name: "asc" } }, { key: "asc" }],
  },
} satisfies Prisma.MachineInclude;
type Row = Prisma.MachineGetPayload<{ include: typeof VIEW }>;

/** False only when HARNESS_ALLOW_KEYLESS is 0. */
export function keylessAllowedByEnv(): boolean {
  return process.env.HARNESS_ALLOW_KEYLESS?.trim() !== "0";
}

/** 32 random bytes need no slow hash: they cannot be guessed. */
function hashOf(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** The machines that may connect, one key each, and their live connections. A key is returned once and never stored. */
export class MachineService {
  private readonly connections = new Set<Connection>();

  constructor(
    private readonly deps: HarnessDeps,
    /** Clients without a key may connect, as the local machine. */
    readonly allowKeyless: boolean,
  ) {}

  async list(): Promise<MachineView[]> {
    const rows = await this.deps.prisma.machine.findMany({ include: VIEW, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return rows.map((r) => this.view(r));
  }

  async create(raw: string): Promise<{ machine: MachineView; key: string }> {
    const name = parseInput(MachineNameSchema, raw, "machine name");
    const { key, columns } = this.newKey();
    try {
      const row = await this.deps.prisma.machine.create({ data: { name, ...columns }, include: VIEW });
      return { machine: this.view(row), key };
    } catch (e) {
      if (!isUniqueViolation(e, "name")) throw e;
      throw new HarnessError({
        code: "VALIDATION",
        error: `A machine named "${name}" already exists`,
        why: "Each machine has its own name, and a revoked machine keeps it.",
        fix: "Choose another name, or give the existing machine a new key.",
      });
    }
  }

  /** The old key stops working at once; the machine keeps its id, tasks and sessions. */
  async reissueKey(id: string): Promise<{ machine: MachineView; key: string }> {
    const { prisma } = this.deps;
    const { key, columns } = this.newKey();
    const { count } = await prisma.machine.updateMany({ where: { id, revokedAt: null }, data: columns });
    const row = await prisma.machine.findUnique({ where: { id }, include: VIEW });
    if (!row) throw unknownMachine(id);
    if (count === 0) throw machineRevoked(row.name);
    this.close(id, `Machine "${row.name}" got a new key; this connection used the old one.`, (c) => c.keyed);
    return { machine: this.view(row), key };
  }

  /** Ends the key, the connections and the open sessions; `active` and `blocked` tasks can be claimed again. */
  async revoke(id: string): Promise<{ machine: MachineView; released: string[] }> {
    const { prisma, now } = this.deps;
    if (id === LOCAL_MACHINE_ID && this.allowKeyless) {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: "This machine cannot be revoked while clients without a key may connect",
        why: "Those clients work as this machine, so it would stay in use.",
        fix: "Give every client a key, set HARNESS_ALLOW_KEYLESS=0, restart the server, then revoke it.",
      });
    }
    const { name, tasks, sessions } = await prisma.$transaction(async (tx) => {
      const machine = await lockToRevoke(tx, id);
      if (!machine) throw unknownMachine(id);
      if (machine.revokedAt) throw machineRevoked(machine.name);
      const at = now();
      await tx.machine.update({ where: { id }, data: { revokedAt: at, keyHash: null } });
      // No claim can come any more. This waits for a promotion or release in progress, then skips or includes its task.
      await tx.$queryRaw`SELECT "id" FROM "Feature"
        WHERE "claimMachineId" = ${id} AND "state" IN ('active', 'blocked') ORDER BY "id" FOR NO KEY UPDATE`;
      const tasks = await tx.feature.findMany({
        where: { claimMachineId: id, state: { in: ["active", "blocked"] } },
        orderBy: [{ repo: { name: "asc" } }, { key: "asc" }],
      });
      for (const t of tasks) {
        const blocked = t.state === "blocked" && t.blockedReason ? ` Was blocked: ${t.blockedReason}` : "";
        await tx.feature.update({
          where: { id: t.id },
          data: {
            state: "not_started",
            ...CLEAR_CLAIM,
            pauseNote: `Released because machine ${machine.name} was revoked.${blocked}`,
          },
        });
      }
      const open = { machineId: id, status: "open" as const };
      const sessions = await tx.session.findMany({ where: open });
      await tx.session.updateMany({ where: open, data: { status: "abandoned", endedAt: at } });
      return { name: machine.name, tasks, sessions };
    }, LOCK_WAIT);
    this.close(id, `Machine "${name}" was revoked.`);
    for (const t of tasks) {
      const session = sessions.find((s) => s.repoId === t.repoId && s.worktreePath === t.claimWorktree);
      if (!session) continue;
      await recordEvent(prisma, session.id, {
        kind: "state_change",
        name: `${t.key}: ${t.state}→not_started`,
        input: { reason: `machine ${name} was revoked`, worktree: t.claimWorktree },
        ok: true,
      });
    }
    const row = await prisma.machine.findUniqueOrThrow({ where: { id }, include: VIEW });
    return { machine: this.view(row), released: tasks.map((t) => t.key) };
  }

  /** null for an unknown, replaced or revoked key. Spaces and line breaks around the key are ignored. */
  async authenticate(key: string): Promise<{ id: string; name: string } | null> {
    const row = await this.deps.prisma.machine.findUnique({
      where: { keyHash: hashOf(key.trim()) },
      select: { id: true, name: true, revokedAt: true },
    });
    return row && !row.revokedAt ? { id: row.id, name: row.name } : null;
  }

  /**
   * Registers a live connection; returns its disconnect function. `close` is called at most once, when the
   * machine's key is replaced or the machine is revoked; the connection is no longer listed by then.
   * `keyed: false` is a client without a key: replacing the key does not concern it.
   */
  connect(machine: Machine, close: (reason: string) => void, opts: { keyed: boolean } = { keyed: true }): () => void {
    const connection = { machine, close, keyed: opts.keyed };
    this.connections.add(connection);
    return () => void this.connections.delete(connection);
  }

  /** Each connected machine once, through its oldest connection. */
  connected(): Machine[] {
    const byId = new Map<string, Machine>();
    for (const { machine } of this.connections) if (!byId.has(machine.id)) byId.set(machine.id, machine);
    return [...byId.values()];
  }

  private close(machineId: string, reason: string, which: (c: Connection) => boolean = () => true): void {
    for (const c of [...this.connections]) {
      if (c.machine.id !== machineId || !which(c)) continue;
      this.connections.delete(c);
      try {
        c.close(reason);
      } catch {
        // The change is stored already: one broken connection must not keep the others open or lose the new key.
      }
    }
  }

  private newKey(): { key: string; columns: { keyHash: string; keyIssuedAt: Date } } {
    const key = `hm_${randomBytes(32).toString("base64url")}`;
    return { key, columns: { keyHash: hashOf(key), keyIssuedAt: this.deps.now() } };
  }

  private view(r: Row): MachineView {
    return {
      id: r.id,
      name: r.name,
      hasKey: r.keyHash !== null,
      createdAt: r.createdAt,
      lastSeenAt: r.lastSeenAt,
      revokedAt: r.revokedAt,
      connected: [...this.connections].some((c) => c.machine.id === r.id),
      holding: r.claims.map((f) => ({ repo: f.repo.name, key: f.key, state: f.state })),
    };
  }
}

function unknownMachine(id: string): HarnessError {
  return new HarnessError({
    code: "NOT_FOUND",
    error: `No machine with the id "${id}"`,
    why: "The harness has no machine with that id.",
    fix: "Reload the dashboard's Machines page and choose one of the listed machines.",
  });
}

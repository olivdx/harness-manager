import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HarnessError } from "../errors.js";
import type { FeatureState, Prisma } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { LOCAL_MACHINE_ID, type Machine } from "../machine/index.js";
import { MachineNameSchema, parseInput } from "../schemas/index.js";
import { isUniqueViolation } from "./db-errors.js";
import { recordEvent } from "./events.js";
import { CLEAR_CLAIM } from "./features.js";
import { LOCK_WAIT, lockToRevoke, machineRevoked } from "./revocation.js";

/** What a client calls itself. Only a label: it never decides access, identity or ownership. */
export interface ClientInfo {
  name: string;
  version: string;
}

/** One open MCP connection. Kept in memory only. */
export interface ConnectionView {
  /** Random; never the Mcp-Session-Id, which would let its holder act as this client. */
  id: string;
  /** null when the client sent no name. */
  client: ClientInfo | null;
  connectedAt: Date;
  lastSeenAt: Date;
  /** The open harness sessions this connection has touched. */
  worktrees: Array<{ repoName: string; worktreePath: string }>;
}

/** A machine as lists show it: never its key or the key's hash. */
export interface MachineView {
  id: string;
  name: string;
  hasKey: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  connected: boolean;
  /** Oldest first. */
  connections: ConnectionView[];
  /** Tasks claimed from this machine and not merged yet, by repo name and key. */
  holding: Array<{ repo: string; key: string; state: FeatureState }>;
}

export interface ConnectOptions {
  /** false is a client without a key: replacing the machine's key does not concern it. */
  keyed: boolean;
  /** As the client sent it; cleaned before it is shown. */
  client?: ClientInfo | null;
  /** When the client's last request came. Default: when it connected. */
  lastSeenAt?: () => Date;
  /** Ids of the harness sessions the connection has touched. */
  sessions?: () => string[];
}

interface Connection {
  id: string;
  machine: Machine;
  close: (reason: string) => void;
  keyed: boolean;
  client: ClientInfo | null;
  connectedAt: Date;
  lastSeenAt: () => Date;
  sessions: () => string[];
}

const LABEL_MAX = 64;
const SEEN_EVERY_MS = 60_000;

/** One line of at most 64 characters, without control characters or marks that change the text's direction. */
function label(raw: string): string {
  const clean = raw.replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").trim();
  return [...clean.slice(0, 2 * LABEL_MAX)].slice(0, LABEL_MAX).join("").trimEnd();
}

function clientOf(raw: ClientInfo | null | undefined): ClientInfo | null {
  const name = label(raw?.name ?? "");
  return raw && name ? { name, version: label(raw.version) } : null;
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
  /** Machine id -> when its lastSeenAt was last written, in ms. */
  private readonly seenAt = new Map<string, number>();

  constructor(
    private readonly deps: HarnessDeps,
    /** Clients without a key may connect, as the local machine. */
    readonly allowKeyless: boolean,
  ) {}

  async list(): Promise<MachineView[]> {
    const rows = await this.deps.prisma.machine.findMany({ include: VIEW, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return this.views(rows);
  }

  async create(raw: string): Promise<{ machine: MachineView; key: string }> {
    const name = parseInput(MachineNameSchema, raw, "machine name");
    const { key, columns } = this.newKey();
    try {
      const row = await this.deps.prisma.machine.create({ data: { name, ...columns }, include: VIEW });
      return { machine: await this.view(row), key };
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
    return { machine: await this.view(row), key };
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
    return { machine: await this.view(row), released: tasks.map((t) => t.key) };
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
   */
  connect(machine: Machine, close: (reason: string) => void, opts: ConnectOptions = { keyed: true }): () => void {
    const connectedAt = this.deps.now();
    const connection: Connection = {
      id: randomUUID(),
      machine,
      close,
      keyed: opts.keyed,
      client: clientOf(opts.client),
      connectedAt,
      lastSeenAt: opts.lastSeenAt ?? (() => connectedAt),
      sessions: opts.sessions ?? (() => []),
    };
    this.connections.add(connection);
    return () => void this.connections.delete(connection);
  }

  /** Each connected machine once, through its oldest connection. */
  connected(): Machine[] {
    const byId = new Map<string, Machine>();
    for (const { machine } of this.connections) if (!byId.has(machine.id)) byId.set(machine.id, machine);
    return [...byId.values()];
  }

  /** The clients whose live connections have touched the harness session, each once. */
  clientsOf(sessionId: string): ClientInfo[] {
    const clients = new Map<string, ClientInfo>();
    for (const { client, sessions } of this.connections) {
      if (client && sessions().includes(sessionId)) clients.set(JSON.stringify([client.name, client.version]), client);
    }
    return [...clients.values()];
  }

  /** Records that the machine was heard from; writes at most once a minute, also when a write fails. */
  async seen(id: string, at: Date): Promise<void> {
    const last = this.seenAt.get(id);
    if (last !== undefined && Math.abs(at.getTime() - last) < SEEN_EVERY_MS) return;
    this.seenAt.set(id, at.getTime());
    await this.deps.prisma.machine.updateMany({ where: { id }, data: { lastSeenAt: at } });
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

  private async view(row: Row): Promise<MachineView> {
    return (await this.views([row]))[0]!;
  }

  private async views(rows: Row[]): Promise<MachineView[]> {
    const ids = [...new Set([...this.connections].flatMap((c) => c.sessions()))];
    const open =
      ids.length === 0
        ? []
        : await this.deps.prisma.session.findMany({
            where: { id: { in: ids }, status: "open" },
            select: { id: true, worktreePath: true, repo: { select: { name: true } } },
            orderBy: [{ startedAt: "asc" }, { id: "asc" }],
          });
    return rows.map((r) => {
      const connections = [...this.connections]
        .filter((c) => c.machine.id === r.id)
        .map((c): ConnectionView => {
          const touched = new Set(c.sessions());
          return {
            id: c.id,
            client: c.client,
            connectedAt: c.connectedAt,
            lastSeenAt: c.lastSeenAt(),
            worktrees: open.filter((s) => touched.has(s.id)).map((s) => ({ repoName: s.repo.name, worktreePath: s.worktreePath })),
          };
        });
      return this.shown(r, connections);
    });
  }

  private shown(r: Row, connections: ConnectionView[]): MachineView {
    return {
      id: r.id,
      name: r.name,
      hasKey: r.keyHash !== null,
      createdAt: r.createdAt,
      lastSeenAt: r.lastSeenAt,
      revokedAt: r.revokedAt,
      connected: connections.length > 0,
      connections,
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

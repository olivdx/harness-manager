import { HarnessError } from "../errors.js";
import type { Machine, Prisma, PrismaClient } from "../generated/prisma/client.js";

/** For transactions that may wait for the other side of `whileNotRevoked`. */
export const LOCK_WAIT = { timeout: 15_000, maxWait: 15_000 } as const;

export function machineRevoked(name: string): HarnessError {
  return new HarnessError({
    code: "MACHINE_REVOKED",
    error: `Machine "${name}" was revoked`,
    why: "A revoked machine keeps its history, but it cannot work or get a new key.",
    fix: "Add the machine again, under another name, on the dashboard's Machines page.",
  });
}

/**
 * Runs `work` in a transaction during which the machine cannot be revoked. A revoke that started first
 * is waited for, and then refuses this; one that starts later waits, and then sees what `work` wrote.
 */
export function whileNotRevoked<T>(
  prisma: PrismaClient,
  machineId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    // The weakest lock that conflicts with the FOR UPDATE of `lockToRevoke`: claims do not wait for each other.
    const [machine] = await tx.$queryRaw<Array<Pick<Machine, "name" | "revokedAt">>>`
      SELECT "name", "revokedAt" FROM "Machine" WHERE "id" = ${machineId} FOR KEY SHARE`;
    if (machine?.revokedAt) throw machineRevoked(machine.name);
    return work(tx);
  }, LOCK_WAIT);
}

/** Locks the machine until the transaction ends, against `whileNotRevoked`. null when it does not exist. */
export async function lockToRevoke(tx: Prisma.TransactionClient, machineId: string): Promise<Machine | null> {
  await tx.$queryRaw`SELECT "id" FROM "Machine" WHERE "id" = ${machineId} FOR UPDATE`;
  return tx.machine.findUnique({ where: { id: machineId } });
}

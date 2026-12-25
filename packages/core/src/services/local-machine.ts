import type { PrismaClient } from "../generated/prisma/client.js";
import { LOCAL_MACHINE_ID, LOCAL_MACHINE_NAME } from "../machine/index.js";
import { isUniqueViolation } from "./db-errors.js";

/**
 * Names the local machine after its host, once: a name it already has is kept. Adds " (2)", " (3)"...
 * when another machine has the name. Returns the stored name.
 */
export async function nameLocalMachine(prisma: PrismaClient, hostname: string): Promise<string> {
  for (let n = 1; ; n++) {
    try {
      await prisma.machine.updateMany({
        where: { id: LOCAL_MACHINE_ID, name: LOCAL_MACHINE_NAME },
        data: { name: n === 1 ? hostname : `${hostname} (${n})` },
      });
      break;
    } catch (e) {
      if (!isUniqueViolation(e, "name")) throw e;
    }
  }
  return (await prisma.machine.findUniqueOrThrow({ where: { id: LOCAL_MACHINE_ID } })).name;
}

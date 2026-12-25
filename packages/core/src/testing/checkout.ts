import { localMachine, type Checkout, type Machine } from "../machine/index.js";

/** This machine, for services built without createHarness. Skills go to the default folder: do not write any. */
export const testMachine: Machine = localMachine({ maxParallelRuns: 2 });

/** The checkout at `dir`, as RepoService.resolve would return it. */
export async function checkoutOf(dir: string, machine: Machine = testMachine): Promise<Checkout> {
  return { ...(await machine.ops.inspectWorktree(dir)), machine };
}

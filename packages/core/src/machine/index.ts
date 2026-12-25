/** Entry of `@harness/core/machine`: usable without a database, so it must not reach Prisma or pg. */
export type { Checkout, ExecRequest, Machine, MachineOps } from "./types.js";
export { LOCAL_MACHINE_ID, LOCAL_MACHINE_NAME, defaultMaxParallelRuns, localMachine, localOps } from "./local.js";
export type { WorktreeInfo } from "../git/inspect.js";
export type { ExecResult } from "../runner/exec.js";
export {
  HEADERS,
  MACHINE_METHOD,
  PROTOCOL_VERSION,
  createRemoteMachine,
  machineDisconnected,
  serveOps,
} from "./protocol.js";

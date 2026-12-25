import { apiBase, machines } from "./api";
import { isApiProblem, load } from "./load";

/**
 * Whether pages name the machine beside a worktree: only once there is more than one. Revoked machines
 * count, since their sessions stay listed. False when the API cannot say: the page shows that problem itself.
 */
export async function severalMachines(): Promise<boolean> {
  const loaded = await load(machines(), { notFoundOn404: false });
  return !isApiProblem(loaded) && loaded.length > 1;
}

/** The centre as a client on this machine reaches it: the dashboard's container uses another host name for it. */
export function centreUrl(): string {
  return `http://127.0.0.1:${new URL(apiBase()).port || "4000"}`;
}

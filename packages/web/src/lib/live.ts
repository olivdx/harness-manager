/** A live agent is a row with an open session; claim-only rows (sessionId null) are not live. */
export function countLiveAgents<T extends { sessionId: string | null }>(agents: readonly T[]): number {
  return agents.filter((a) => a.sessionId !== null).length;
}

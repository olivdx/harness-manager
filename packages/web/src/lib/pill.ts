export type PillKind = "feature" | "session" | "live" | "run" | "repo" | "machine";
export type PillTone = "green" | "blue" | "amber" | "red" | "gray";
export interface Pill {
  label: string;
  tone: PillTone;
}

const PILLS: Record<PillKind, Record<string, Pill>> = {
  feature: {
    not_started: { label: "Not started", tone: "gray" },
    active: { label: "Active", tone: "blue" },
    blocked: { label: "Blocked", tone: "amber" },
    passing: { label: "Ready to merge", tone: "green" },
    merged: { label: "Merged", tone: "gray" },
  },
  live: {
    working: { label: "Working", tone: "blue" },
    running_check: { label: "Running", tone: "green" },
    quiet: { label: "Quiet", tone: "gray" },
    paused: { label: "Paused", tone: "gray" },
    orphaned: { label: "Orphaned", tone: "amber" },
  },
  session: {
    open: { label: "Open", tone: "blue" },
    clean: { label: "Clean", tone: "green" },
    unclean: { label: "Unclean", tone: "amber" },
    abandoned: { label: "Abandoned", tone: "red" },
  },
  run: {
    queued: { label: "Queued", tone: "gray" },
    running: { label: "Running", tone: "green" },
    passed: { label: "Passed", tone: "green" },
    failed: { label: "Failed", tone: "red" },
    timed_out: { label: "Timed out", tone: "red" },
    error: { label: "Error", tone: "red" },
  },
  machine: {
    connected: { label: "Connected", tone: "green" },
  },
  repo: {
    ready: { label: "Ready", tone: "green" },
    initializing: { label: "Initializing", tone: "amber" },
  },
};

/** Label and tone for a status value; an unknown value shows as itself in gray. */
export function pillFor(kind: PillKind, value: string): Pill {
  const table = PILLS[kind];
  const pill = Object.hasOwn(table, value) ? table[value] : undefined;
  return pill ? { ...pill } : { label: value, tone: "gray" };
}

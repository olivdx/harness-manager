import { describe, it, expect } from "vitest";
import { pillFor, type PillKind, type PillTone } from "./pill";

const cases: Array<[PillKind, string, string, PillTone]> = [
  ["feature", "not_started", "Not started", "gray"],
  ["feature", "active", "Active", "blue"],
  ["feature", "blocked", "Blocked", "amber"],
  ["feature", "passing", "Ready to merge", "green"],
  ["feature", "merged", "Merged", "gray"],
  ["live", "working", "Working", "blue"],
  ["live", "running_check", "Running", "green"],
  ["live", "quiet", "Quiet", "gray"],
  ["live", "orphaned", "Orphaned", "amber"],
  ["live", "paused", "Paused", "gray"],
  ["session", "open", "Open", "blue"],
  ["session", "clean", "Clean", "green"],
  ["session", "unclean", "Unclean", "amber"],
  ["session", "abandoned", "Abandoned", "red"],
  ["run", "queued", "Queued", "gray"],
  ["run", "running", "Running", "green"],
  ["run", "passed", "Passed", "green"],
  ["run", "failed", "Failed", "red"],
  ["run", "timed_out", "Timed out", "red"],
  ["run", "error", "Error", "red"],
  ["machine", "connected", "Connected", "green"],
  ["repo", "ready", "Ready", "green"],
  ["repo", "initializing", "Initializing", "amber"],
];

describe("pillFor", () => {
  it.each(cases)("%s %s -> %s (%s)", (kind, value, label, tone) => {
    expect(pillFor(kind, value)).toEqual({ label, tone });
  });

  it("falls back to the raw value in gray for an unknown value", () => {
    expect(pillFor("run", "exploded")).toEqual({ label: "exploded", tone: "gray" });
  });

  it("does not resolve inherited object keys as values", () => {
    expect(pillFor("feature", "toString")).toEqual({ label: "toString", tone: "gray" });
  });
});

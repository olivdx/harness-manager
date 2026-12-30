import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FeatureRow } from "@/lib/api";
import { TaskDetailModal } from "./TaskDetailModal";

const row = (requiredSkills: string[]): FeatureRow => ({
  id: "id-F01",
  key: "F01",
  behavior: "b",
  description: null,
  verification: "pnpm test",
  state: "not_started",
  dependsOn: [],
  requiredSkills,
  claimWorktree: null,
  machineName: null,
  claimBranch: null,
  pauseNote: null,
  progress: null,
  blockedReason: null,
  stale: false,
  regressed: false,
  verificationEdited: false,
  mergedAt: null,
  lastRun: null,
  passedRun: null,
});

describe("required skills in the task modal", () => {
  it("are listed", () => {
    render(<TaskDetailModal row={row(["superpowers:test-driven-development", "kit:alpha"])} onClose={() => {}} />);
    expect(screen.getByText("Required skills")).toBeTruthy();
    expect(screen.getByText("superpowers:test-driven-development, kit:alpha")).toBeTruthy();
  });

  it("are left out when the task has none", () => {
    render(<TaskDetailModal row={row([])} onClose={() => {}} />);
    expect(screen.queryByText("Required skills")).toBeNull();
  });
});

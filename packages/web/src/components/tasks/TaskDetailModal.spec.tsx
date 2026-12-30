import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePathname, useSearchParams } from "next/navigation";
import type { FeatureRow } from "@/lib/api";
import { TaskBoard } from "./TaskBoard";
import { TaskDetailModal } from "./TaskDetailModal";
import { TasksTable } from "./TasksTable";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useSearchParams: vi.fn(),
}));

const NOW = Date.parse("2026-12-21T12:00:00.000Z");

function feature(over: Partial<FeatureRow> & Pick<FeatureRow, "key" | "behavior" | "state">): FeatureRow {
  return {
    id: `id-${over.key}`,
    description: null,
    verification: "pnpm test",
    dependsOn: [],
    requiredSkills: [],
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
    ...over,
  };
}

const FULL = feature({
  key: "F01",
  behavior: "Login works\nwith email and password",
  state: "blocked",
  verification: "pnpm test -- --bail",
  dependsOn: ["F00", "auth"],
  claimWorktree: "d:/1hoodlabs/wt-login",
  claimBranch: "feat/login",
  pauseNote: "waiting on review",
  blockedReason: "needs api key",
  stale: true,
  regressed: true,
  verificationEdited: true,
  mergedAt: "2026-12-21T10:00:00.000Z",
  lastRun: { id: "run-1", status: "failed", durationMs: 4_230, finishedAt: "2026-12-21T11:55:00.000Z" },
  passedRun: {
    id: "run-0",
    commitSha: "0123456789abcdef",
    branch: "feat/login",
    diffStat: { files: 3, insertions: 12, deletions: 3 },
  },
});

const BARE = feature({ key: "F02", behavior: "Signup form validates input", state: "not_started" });

beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue("/repos/r1");
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>);
});

afterEach(() => vi.clearAllMocks());

describe("TaskDetailModal", () => {
  it("renders every detail field for a full sample row", () => {
    render(<TaskDetailModal row={FULL} now={NOW} onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby");
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)).toHaveTextContent("F01");

    expect(within(dialog).getByText("Blocked")).toBeInTheDocument();
    expect(within(dialog).getByText("Stale")).toBeInTheDocument();
    expect(within(dialog).getByText("Regressed")).toBeInTheDocument();
    expect(within(dialog).getByText("Edited")).toBeInTheDocument();

    const behavior = within(dialog).getByText("Behavior").closest("section")?.querySelector("p");
    expect(behavior?.textContent).toBe("Login works\nwith email and password");
    expect(within(dialog).getByText("pnpm test -- --bail")).toHaveClass("font-mono");
    expect(within(dialog).getByText("F00, auth")).toBeInTheDocument();
    expect(within(dialog).getAllByText("feat/login").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("d:/1hoodlabs/wt-login")).toBeInTheDocument();
    expect(within(dialog).getByText("needs api key")).toBeInTheDocument();
    expect(within(dialog).getByText("waiting on review")).toBeInTheDocument();

    const lastRun = within(dialog).getByRole("link", { name: /failed/i });
    expect(lastRun).toHaveAttribute("href", "/runs/run-1");
    expect(lastRun).toHaveTextContent("4.2s");
    expect(lastRun).toHaveTextContent("5m ago");

    expect(within(dialog).getByText("0123456")).toBeInTheDocument();
    expect(within(dialog).getByText("3 files · +12 −3")).toBeInTheDocument();
    expect(within(dialog).getByText(/merged/i)).toBeInTheDocument();
  });

  it("renders the description as Markdown between Behavior and Verification", () => {
    const row = { ...BARE, description: "**Files:** `a.ts`\n\n- [ ] Step 1: write the test" };
    render(<TaskDetailModal row={row} now={NOW} onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog");
    const section = within(dialog).getByText("Description").closest("section")!;
    expect(within(section).getByText("a.ts").tagName).toBe("CODE");
    expect(within(section).getByRole("checkbox")).not.toBeChecked();
    expect(section.previousElementSibling).toHaveTextContent("Behavior");
    expect(section.nextElementSibling).toHaveTextContent("Verification");
  });

  it("hides sections that are absent on a bare row", () => {
    render(<TaskDetailModal row={BARE} now={NOW} onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("F02")).toBeInTheDocument();
    expect(within(dialog).getByText("Signup form validates input")).toBeInTheDocument();
    expect(within(dialog).getByText("pnpm test")).toBeInTheDocument();
    expect(within(dialog).queryByText("Description")).toBeNull();
    expect(within(dialog).queryByText("Stale")).toBeNull();
    expect(within(dialog).queryByText("Regressed")).toBeNull();
    expect(within(dialog).queryByText("Edited")).toBeNull();
    expect(within(dialog).queryByText(/claim/i)).toBeNull();
    expect(within(dialog).queryByText(/blocked reason/i)).toBeNull();
    expect(within(dialog).queryByText(/pause note/i)).toBeNull();
    expect(within(dialog).queryByText(/last run/i)).toBeNull();
    expect(within(dialog).queryByText(/passed run/i)).toBeNull();
    expect(within(dialog).queryByText(/merged at/i)).toBeNull();
    expect(within(dialog).getByText("—")).toBeInTheDocument();
  });

  it("closes on Escape, the close button and a backdrop click, but not on a panel click", () => {
    const onClose = vi.fn();
    render(<TaskDetailModal row={BARE} now={NOW} onClose={onClose} />);
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    fireEvent.click(screen.getByTestId("task-modal-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("task detail triggers", () => {
  it("opens the dialog when a task key in TasksTable is clicked", () => {
    render(<TasksTable rows={[FULL, BARE]} now={NOW} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "F01" }));
    const dialog = screen.getByRole("dialog");
    const behavior = within(dialog).getByText("Behavior").closest("section")?.querySelector("p");
    expect(behavior?.textContent).toBe("Login works\nwith email and password");
  });

  it("does not open the dialog when the Last run link in a table row is clicked", () => {
    render(<TasksTable rows={[FULL]} now={NOW} />);
    const lastRun = screen.getByRole("link", { name: /4\.2s/ });
    lastRun.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(lastRun);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the dialog when a TaskBoard card is clicked", () => {
    render(<TaskBoard rows={[FULL, BARE]} now={NOW} />);
    fireEvent.click(screen.getByRole("button", { name: /F02/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Signup form validates input")).toBeInTheDocument();
  });

  it("shows on a board card what the task's worktree has changed", () => {
    const progress = { commits: 1, files: 4, changedAt: new Date(NOW - 5 * 60_000).toISOString() };
    render(<TaskBoard rows={[feature({ key: "F03", behavior: "b", state: "active", progress }), BARE]} now={NOW} />);
    expect(screen.getByRole("button", { name: /F03/ })).toHaveTextContent("1 commit · 4 files · changed 5m ago");
    expect(screen.getByRole("button", { name: /F02/ })).not.toHaveTextContent(/commit|No changes/);
  });

  it("does not open the dialog when the Last run link on a board card is clicked", () => {
    render(<TaskBoard rows={[FULL]} now={NOW} />);
    const lastRun = screen.getByRole("link", { name: /failed/i });
    lastRun.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(lastRun);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { usePathname, useSearchParams } from "next/navigation";
import type { FeatureRow } from "@/lib/api";
import { TasksTable } from "./TasksTable";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useSearchParams: vi.fn(),
}));

function at(pathname: string, search = "") {
  vi.mocked(usePathname).mockReturnValue(pathname);
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(search) as unknown as ReturnType<typeof useSearchParams>);
}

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

const ROWS: FeatureRow[] = [
  feature({
    key: "F01",
    behavior: "Login works with email and password",
    state: "passing",
    lastRun: { id: "run-1", status: "passed", durationMs: 4_230, finishedAt: "2026-12-21T11:55:00.000Z" },
    passedRun: {
      id: "run-1",
      commitSha: "0123456789abcdef",
      branch: "feat/login",
      diffStat: { files: 3, insertions: 12, deletions: 3 },
    },
  }),
  feature({ key: "F02", behavior: "Signup form validates input", state: "active", claimBranch: "feat/signup", stale: true }),
  feature({ key: "F03", behavior: "Logout clears the session", state: "merged", regressed: true }),
  feature({ key: "F04", behavior: "Rate-limit LOGIN attempts", state: "not_started" }),
  feature({ key: "F05", behavior: "Password reset email", state: "passing" }),
];

/** Task keys of the body rows, in order. */
const keys = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).queryByText(/^F\d\d$/)?.textContent);

beforeEach(() => at("/repos/r1"));
afterEach(() => vi.clearAllMocks());

describe("TasksTable", () => {
  it("renders the TASK, BRANCH, LAST RUN and DIFF columns", () => {
    render(<TasksTable rows={ROWS} now={NOW} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Task", "", "Branch", "Last run", "Diff"]);
    expect(keys()).toEqual(["F01", "F02", "F03", "F04", "F05"]);
  });

  it("with q shows only rows whose key or behavior matches, case-insensitively", () => {
    render(<TasksTable rows={ROWS} q="login" now={NOW} />);
    expect(keys()).toEqual(["F01", "F04"]);
  });

  it("matches q against the key too", () => {
    render(<TasksTable rows={ROWS} q="f03" now={NOW} />);
    expect(keys()).toEqual(["F03"]);
  });

  it("with filter 'merge' shows only passing tasks", () => {
    render(<TasksTable rows={ROWS} filter="merge" now={NOW} />);
    expect(keys()).toEqual(["F01", "F05"]);
  });

  it("shows the diff as +ins −del, right-aligned", () => {
    render(<TasksTable rows={ROWS} now={NOW} />);
    const cell = screen.getByRole("cell", { name: "+12 −3" });
    expect(cell).toHaveClass("text-right");
  });

  it("shows the state pill, plus stale and regressed flags", () => {
    render(<TasksTable rows={ROWS} now={NOW} />);
    const row = (key: string) => screen.getByText(key).closest("tr") as HTMLElement;
    expect(within(row("F01")).getByText("Ready to merge")).toBeInTheDocument();
    expect(within(row("F02")).getByText("Active")).toBeInTheDocument();
    expect(within(row("F02")).getByText("Stale")).toBeInTheDocument();
    expect(within(row("F03")).getByText("Regressed")).toBeInTheDocument();
    expect(within(row("F01")).queryByText("Stale")).toBeNull();
  });

  it("flags an edited verification command in amber, with the current command as its title", () => {
    render(
      <TasksTable
        rows={[
          feature({ key: "F06", behavior: "Edited check", state: "passing", verificationEdited: true, verification: "pnpm test -- --bail" }),
          feature({ key: "F07", behavior: "Untouched check", state: "passing" }),
        ]}
        now={NOW}
      />,
    );
    const row = (key: string) => screen.getByText(key).closest("tr") as HTMLElement;
    const flag = within(row("F06")).getByText("Edited");
    expect(flag).toHaveClass("text-amber");
    expect(flag).toHaveAttribute("title", "pnpm test -- --bail");
    expect(within(row("F07")).queryByText("Edited")).toBeNull();
  });

  it("shows the claim branch, or the passed run's branch", () => {
    render(<TasksTable rows={ROWS} now={NOW} />);
    expect(screen.getByText("feat/signup")).toHaveClass("font-mono");
    expect(screen.getByText("feat/login")).toHaveClass("font-mono");
  });

  it("links the last run to its page with duration and relative time", () => {
    render(<TasksTable rows={ROWS} now={NOW} />);
    const link = screen.getByRole("link", { name: /4\.2s/ });
    expect(link).toHaveAttribute("href", "/runs/run-1");
    expect(link).toHaveTextContent("4.2s · 5m ago");
  });

  it("links 'All' and 'Ready to merge' to ?filter=, keeping the other params", () => {
    at("/repos/r1", "q=login&days=30&filter=merge");
    render(<TasksTable rows={ROWS} q="login" filter="merge" now={NOW} />);
    const all = screen.getByRole("link", { name: "All" });
    const merge = screen.getByRole("link", { name: "Ready to merge" });
    expect(all).toHaveAttribute("href", "/repos/r1?q=login&days=30");
    expect(merge).toHaveAttribute("href", "/repos/r1?q=login&days=30&filter=merge");
    expect(merge).toHaveAttribute("aria-current", "true");
    expect(all).not.toHaveAttribute("aria-current");
  });

  it("says why the table is empty", () => {
    const { unmount } = render(<TasksTable rows={ROWS} q="nothing-like-this" now={NOW} />);
    expect(screen.getByText(/No tasks match/)).toBeInTheDocument();
    unmount();
    render(<TasksTable rows={[]} now={NOW} />);
    expect(screen.getByText("No tasks yet")).toBeInTheDocument();
  });
});

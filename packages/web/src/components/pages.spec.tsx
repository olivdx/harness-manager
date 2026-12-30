import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { FeatureRow, RepoSummary, RunDetail, Session, SessionEvent } from "@/lib/api";
import { TaskBoard } from "./tasks/TaskBoard";
import { ReadyToMergeTable } from "./merge/ReadyToMergeTable";
import { HandoffIssues } from "./sessions/HandoffIssues";
import { SessionTable } from "./sessions/SessionTable";
import { EventTimeline } from "./sessions/EventTimeline";
import { RunOutput } from "./runs/RunOutput";
import { RepoTable } from "./repos/RepoTable";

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

const PASSING = feature({
  key: "F01",
  behavior: "Login works with email and password",
  state: "passing",
  passedRun: {
    id: "run-1",
    commitSha: "0123456789abcdef",
    branch: "feat/login",
    diffStat: { files: 3, insertions: 12, deletions: 3 },
  },
});

const FEATURES: FeatureRow[] = [
  PASSING,
  feature({ key: "F02", behavior: "Signup form validates input", state: "active", claimBranch: "feat/signup" }),
  feature({ key: "F03", behavior: "Logout clears the session", state: "merged" }),
  feature({ key: "F04", behavior: "Rate-limit LOGIN attempts", state: "not_started" }),
  feature({ key: "F05", behavior: "Password reset email", state: "blocked", blockedReason: "Waits on F02" }),
];

describe("TaskBoard", () => {
  it("renders the five state columns in order, Merged last", () => {
    render(<TaskBoard rows={FEATURES} />);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Not started",
      "Active",
      "Blocked",
      "Ready to merge",
      "Merged",
    ]);
  });

  it("puts each task in its state's column", () => {
    render(<TaskBoard rows={FEATURES} />);
    const column = (name: string) => screen.getByRole("region", { name });
    expect(within(column("Merged")).getByText("F03")).toBeInTheDocument();
    expect(within(column("Ready to merge")).getByText("F01")).toBeInTheDocument();
    expect(within(column("Blocked")).getByText("Waits on F02")).toBeInTheDocument();
    expect(within(column("Active")).queryByText("F01")).toBeNull();
  });

  it("flags an edited verification command on the card, with the command as its title", () => {
    render(
      <TaskBoard
        rows={[
          feature({ key: "F06", behavior: "Edited check", state: "active", verificationEdited: true, verification: "pnpm test -- --bail" }),
          feature({ key: "F07", behavior: "Untouched check", state: "active" }),
        ]}
      />,
    );
    const card = (key: string) => screen.getByText(key).closest("li") as HTMLElement;
    const flag = within(card("F06")).getByText("Edited");
    expect(flag).toHaveClass("text-amber");
    expect(flag).toHaveAttribute("title", "pnpm test -- --bail");
    expect(within(card("F07")).queryByText("Edited")).toBeNull();
  });

  it("with q keeps only tasks whose key or behavior matches", () => {
    render(<TaskBoard rows={FEATURES} q="login" />);
    expect(screen.getByText("F01")).toBeInTheDocument();
    expect(screen.getByText("F04")).toBeInTheDocument();
    expect(screen.queryByText("F02")).toBeNull();
    expect(screen.queryByText("F03")).toBeNull();
  });
});

describe("ReadyToMergeTable", () => {
  it("shows the 7-char commit, the diff, the branch and a link to the passed run", () => {
    render(<ReadyToMergeTable rows={[PASSING]} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Key",
      "Behavior",
      "Branch",
      "Commit",
      "Diff",
      "Verify",
    ]);
    const sha = screen.getByText("0123456");
    expect(sha).toHaveClass("font-mono");
    expect(screen.queryByText("0123456789abcdef")).toBeNull();
    expect(screen.getByRole("cell", { name: "+12 −3" })).toBeInTheDocument();
    expect(screen.getByText("feat/login")).toHaveClass("font-mono");
    expect(screen.getByRole("link", { name: /output/i })).toHaveAttribute("href", "/runs/run-1");
  });

  it("flags a task whose verification command was edited, with the command as its title", () => {
    const edited = { ...PASSING, verificationEdited: true, verification: "pnpm test -- --bail" };
    const other = feature({ key: "F09", behavior: "Untouched check", state: "passing" });
    render(<ReadyToMergeTable rows={[edited, other]} />);
    const row = (key: string) => screen.getByText(key).closest("tr") as HTMLElement;
    const flag = within(row("F01")).getByText("Edited");
    expect(flag).toHaveClass("text-amber");
    expect(flag).toHaveAttribute("title", "pnpm test -- --bail");
    expect(within(row("F09")).queryByText("Edited")).toBeNull();
  });

  it("says when nothing is ready", () => {
    render(<ReadyToMergeTable rows={[]} />);
    expect(screen.getByText("No tasks are ready to merge")).toBeInTheDocument();
  });
});

describe("HandoffIssues", () => {
  const report = {
    issues: [
      { check: "verification", error: "F01 has no passing run", why: "Passing needs proof.", fix: "Run harness_run_verification for F01" },
      { check: "trace_commits", error: "1 commit carries AI attribution", why: "Repos stay clean.", fix: "Rewrite the commit without the trailer" },
    ],
    runIds: ["run-1"],
  };

  it("renders one row per issue with its check, error, why and fix", () => {
    render(<HandoffIssues report={report} />);
    expect(screen.getByText("Run harness_run_verification for F01")).toBeInTheDocument();
    expect(screen.getByText("Rewrite the commit without the trailer")).toBeInTheDocument();
    expect(screen.getByText("trace_commits")).toHaveClass("font-mono");
    expect(screen.getByText("F01 has no passing run")).toBeInTheDocument();
    expect(screen.getByText("Repos stay clean.")).toBeInTheDocument();
    expect(screen.queryByText("No issues")).toBeNull();
  });

  it("says 'No issues' when the report has none", () => {
    render(<HandoffIssues report={{ issues: [], runIds: [] }} />);
    expect(screen.getByText("No issues")).toBeInTheDocument();
  });

  it("shows the force reason when the session was closed with force", () => {
    render(<HandoffIssues report={report} forceReason="Hotfix had to ship tonight" />);
    expect(screen.getByText("Hotfix had to ship tonight")).toBeInTheDocument();
  });

  it("says there is no report before the handoff", () => {
    render(<HandoffIssues report={null} />);
    expect(screen.getByText("No handoff yet")).toBeInTheDocument();
  });
});

function run(over: Partial<RunDetail> = {}): RunDetail {
  return {
    id: "run-9",
    repoId: "r1",
    sessionId: "s1",
    featureId: "id-F01",
    featureKey: "F01",
    kind: "feature",
    status: "failed",
    command: "pnpm exec vitest run",
    cwd: "D:/work/alpha-wt/login",
    machineName: "desk",
    shell: null,
    exclusive: false,
    pid: 4242,
    exitCode: 1,
    durationMs: 4_230,
    stdoutTail: "\u001b[31mFAIL\u001b[0m",
    stderrTail: "",
    branch: "feat/login",
    commitSha: "fedcba9876543210",
    dirty: true,
    headMoved: false,
    mergeBase: null,
    diffStat: null,
    queuedAt: "2026-12-21T11:55:00.000Z",
    startedAt: "2026-12-21T11:55:01.000Z",
    finishedAt: "2026-12-21T11:55:05.000Z",
    ...over,
  };
}

describe("RunOutput", () => {
  it("strips ANSI escape codes from the output", () => {
    const { container } = render(<RunOutput run={run()} />);
    expect(screen.getByText("FAIL")).toHaveClass("font-mono");
    expect(container.textContent).not.toContain("\u001b");
    expect(container.textContent).not.toContain("[31m");
  });

  it("shows the command, status, exit code, duration, branch, short SHA and dirty flag", () => {
    render(<RunOutput run={run()} />);
    expect(screen.getByText("pnpm exec vitest run")).toHaveClass("font-mono");
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Exit code").closest("div")).toHaveTextContent(/^Exit code1$/);
    expect(screen.getByText("4.2s")).toBeInTheDocument();
    expect(screen.getByText("feat/login")).toHaveClass("font-mono");
    expect(screen.getByText("fedcba9")).toHaveClass("font-mono");
    expect(screen.getByText("Dirty")).toBeInTheDocument();
  });

  it("says when the code changed during the run, and only then", () => {
    const { rerender } = render(<RunOutput run={run({ headMoved: true })} />);
    expect(screen.getByText("Code changed during the run")).toBeInTheDocument();
    rerender(<RunOutput run={run({ headMoved: false })} />);
    expect(screen.queryByText("Code changed during the run")).not.toBeInTheDocument();
  });

  it("marks a clean tree and an empty stream", () => {
    render(<RunOutput run={run({ dirty: false, stdoutTail: "", status: "passed", exitCode: 0 })} />);
    expect(screen.getByText("Clean")).toBeInTheDocument();
    expect(screen.getAllByText("No output")).toHaveLength(2);
  });
});

function repo(over: Partial<RepoSummary> & Pick<RepoSummary, "id" | "name">): RepoSummary {
  return {
    description: null,
    status: "ready",
    checkouts: [{ machineName: "desk", localPath: `D:/work/${over.name}` }],
    tasksDone: 3,
    tasksTotal: 8,
    agentsLive: 1,
    runsActive: 0,
    readyToMerge: 2,
    uncleanSessions: 0,
    lastActivityAt: "2026-12-21T11:55:00.000Z",
    ...over,
  };
}

const REPOS = [
  repo({ id: "r1", name: "harness-manager" }),
  repo({ id: "r2", name: "shop-api", status: "initializing", lastActivityAt: null }),
  repo({ id: "r3", name: "Harness-docs" }),
];

/** Repo names of the body rows, in order. */
const repoNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).queryAllByRole("link")[0]?.textContent);

describe("RepoTable", () => {
  it("renders the REPO, STATUS, TASKS, AGENTS, READY TO MERGE and LAST ACTIVITY columns", () => {
    render(<RepoTable rows={REPOS} now={NOW} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Repo",
      "Status",
      "Tasks",
      "Agents",
      "Ready to merge",
      "Last activity",
    ]);
    const row = screen.getByRole("link", { name: "harness-manager" }).closest("tr") as HTMLElement;
    expect(screen.getByRole("link", { name: "harness-manager" })).toHaveAttribute("href", "/repos/r1");
    expect(within(row).getByText("Ready")).toBeInTheDocument();
    expect(within(row).getAllByRole("cell")[2]).toHaveTextContent(/^3\/8$/);
    expect(within(row).getByText("5m ago")).toBeInTheDocument();
  });

  it("with q keeps only repos whose name matches, case-insensitively", () => {
    render(<RepoTable rows={REPOS} q="harness" now={NOW} />);
    expect(repoNames()).toEqual(["harness-manager", "Harness-docs"]);
  });

  it("says why the table is empty", () => {
    const { unmount } = render(<RepoTable rows={REPOS} q="nothing" now={NOW} />);
    expect(screen.getByText("No repositories match “nothing”")).toBeInTheDocument();
    unmount();
    render(<RepoTable rows={[]} now={NOW} />);
    expect(screen.getByText("No repositories yet")).toBeInTheDocument();
  });
});

function session(over: Partial<Session> = {}): Session {
  return {
    id: "s1",
    repoId: "r1",
    worktreePath: "D:/work/alpha-wt/login",
    machineName: "desk",
    status: "unclean",
    branch: "feat/login",
    startCommit: "aaaaaaa1111111",
    endCommit: "bbbbbbb2222222",
    pid: 4242,
    lastSeenAt: "2026-12-21T11:58:00.000Z",
    startedAt: "2026-12-21T10:00:00.000Z",
    endedAt: "2026-12-21T11:00:00.000Z",
    summary: null,
    notes: null,
    handoffReport: null,
    forceReason: "Hotfix",
    ...over,
  };
}

describe("SessionTable", () => {
  it("links each session to its page with branch, status pill and commits", () => {
    render(<SessionTable rows={[session()]} now={NOW} />);
    expect(screen.getByRole("link", { name: "login" })).toHaveAttribute("href", "/sessions/s1");
    expect(screen.getByText("feat/login")).toHaveClass("font-mono");
    expect(screen.getByText("Unclean")).toBeInTheDocument();
    expect(screen.getByText("aaaaaaa → bbbbbbb")).toHaveClass("font-mono");
  });

  it("says when there are no sessions", () => {
    render(<SessionTable rows={[]} now={NOW} />);
    expect(screen.getByText("No sessions yet")).toBeInTheDocument();
  });
});

function event(over: Partial<SessionEvent> & Pick<SessionEvent, "id" | "name">): SessionEvent {
  return {
    sessionId: "s1",
    at: "2026-12-21T11:00:00.000Z",
    kind: "tool_call",
    input: null,
    output: null,
    ok: true,
    durationMs: 120,
    ...over,
  };
}

describe("EventTimeline", () => {
  it("lists events in order and links run events to their run", () => {
    render(
      <EventTimeline
        events={[
          event({ id: "e1", name: "harness_claim_feature" }),
          event({ id: "e2", kind: "run", name: "feature: pnpm test", ok: false, output: { runId: "run-9", status: "failed" } }),
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => within(li).getByText(/harness_claim_feature|feature: pnpm test/).textContent)).toEqual([
      "harness_claim_feature",
      "feature: pnpm test",
    ]);
    expect(within(items[1] as HTMLElement).getByRole("link")).toHaveAttribute("href", "/runs/run-9");
    expect(within(items[0] as HTMLElement).queryByRole("link")).toBeNull();
  });

  it("says when there are no events", () => {
    render(<EventTimeline events={[]} />);
    expect(screen.getByText("No events yet")).toBeInTheDocument();
  });
});

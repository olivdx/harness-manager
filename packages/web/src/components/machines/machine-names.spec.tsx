import type { ReactElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeatureRow, LiveAgent, LiveData, LiveRun } from "@/lib/api";
import LivePage from "@/app/(global)/live/page";
import RunPage from "@/app/(global)/runs/[id]/page";
import SessionPage from "@/app/(global)/sessions/[id]/page";
import ConfigPage from "@/app/repos/[id]/config/page";
import SessionsPage from "@/app/repos/[id]/sessions/page";
import { LivePanel } from "@/components/live/LivePanel";
import { TaskDetailModal } from "@/components/tasks/TaskDetailModal";

const AT = "2026-12-24T12:00:00.000Z";
const CLAUDE = { name: "claude-code", version: "2.1.0" };
const CURSOR = { name: "cursor-vscode", version: "1.0.0" };

const AGENT: LiveAgent = {
  sessionId: "s1",
  repoId: "r1",
  repoName: "alpha",
  worktreePath: "D:/work/login",
  machineName: "desk",
  clients: [CLAUDE],
  branch: "feat/login",
  status: "working",
  claim: null,
  pauseNote: null,
  progress: null,
  lastEvent: null,
  startedAt: AT,
};
const RUN: LiveRun = {
  id: "run-1",
  repoId: "r1",
  worktreePath: "D:/work/login",
  machineName: "desk",
  kind: "check",
  command: "pnpm test",
  status: "running",
  elapsedMs: 1000,
  featureKey: null,
};
const live = (agents: LiveAgent[], runs: LiveRun[] = []): LiveData => ({
  agents,
  runs,
  readyToMerge: { total: 0, byRepo: {} },
});

const SESSION = {
  id: "s1",
  repoId: "r1",
  worktreePath: "D:/work/login",
  machineName: "desk",
  status: "open",
  branch: "feat/login",
  startCommit: "aaaaaaa1",
  endCommit: null,
  startedAt: AT,
  lastSeenAt: AT,
  endedAt: null,
  summary: null,
  handoffReport: null,
  forceReason: null,
  events: [],
};
const API: Record<string, unknown> = {
  "/repos": [{ id: "r1", name: "alpha" }],
  "/repos/r1": {
    id: "r1",
    name: "alpha",
    checkouts: [{ machineName: "desk", localPath: "D:/work/alpha" }],
    mainBranch: "main",
    shell: null,
    remoteUrl: null,
    rootCommit: "ccccccc1",
    setupCommand: null,
    checkCommands: [],
    hardConstraints: [],
  },
  "/repos/r1/sessions": [SESSION],
  "/sessions/s1": SESSION,
  "/runs/run-1": {
    ...RUN,
    sessionId: "s1",
    cwd: "D:/work/login",
    status: "passed",
    exitCode: 0,
    durationMs: 1000,
    stdoutTail: "",
    stderrTail: "",
    branch: "feat/login",
    commitSha: "bbbbbbb1",
    dirty: false,
    headMoved: false,
    queuedAt: AT,
  },
  "/live": live([AGENT], [RUN]),
};

/** Renders a page against an API with this many machines. */
async function open(page: () => Promise<ReactElement>, machines: number, over: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    ...API,
    "/machines": Array.from({ length: machines }, (_, i) => ({ id: `m${i}` })),
    ...over,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = answers[new URL(url).pathname];
      return new Response(JSON.stringify(body ?? { error: "not found" }), { status: body === undefined ? 404 : 200 });
    }),
  );
  return render(await page());
}
const id = (value: string) => ({ params: Promise.resolve({ id: value }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the machine's name beside a worktree", () => {
  const pages: Array<[string, () => Promise<ReactElement>, number]> = [
    ["Live (agent and run)", () => LivePage(), 2],
    ["Sessions", () => SessionsPage(id("r1")), 1],
    ["a session", () => SessionPage(id("s1")), 1],
    ["a run", () => RunPage(id("run-1")), 1],
  ];
  it.each(pages)("%s: shown with two machines, not with one", async (_name, page, times) => {
    const { unmount } = await open(page, 2);
    expect(screen.getAllByText(/desk/)).toHaveLength(times);
    unmount();
    await open(page, 1);
    expect(screen.queryByText(/desk/)).toBeNull();
  });

  it("the Live panel: shown for agents and runs only when asked", () => {
    const { rerender } = render(<LivePanel data={live([AGENT], [RUN])} showMachine />);
    expect(screen.getAllByText(/desk/)).toHaveLength(2);
    rerender(<LivePanel data={live([AGENT], [RUN])} showMachine={false} />);
    expect(screen.queryByText(/desk/)).toBeNull();
  });

  it("a task's claim: shown only when asked", () => {
    const row = {
      id: "f1",
      key: "login",
      behavior: "Login works",
      description: null,
      verification: "pnpm test",
      state: "active",
      dependsOn: [],
      requiredSkills: [],
      claimWorktree: "D:/work/login",
      machineName: "desk",
      claimBranch: "feat/login",
      pauseNote: null,
      progress: null,
      blockedReason: null,
      stale: false,
      regressed: false,
      verificationEdited: false,
      mergedAt: null,
      lastRun: null,
      passedRun: null,
    } satisfies FeatureRow;
    const { rerender } = render(<TaskDetailModal row={row} showMachine onClose={() => {}} />);
    expect(screen.getByText(/desk/)).toBeInTheDocument();
    rerender(<TaskDetailModal row={row} showMachine={false} onClose={() => {}} />);
    expect(screen.queryByText(/desk/)).toBeNull();
  });

  it("the repo config lists each machine's local path", async () => {
    const checkouts = [
      { machineName: "desk", localPath: "D:/work/alpha" },
      { machineName: "laptop", localPath: "/home/x/alpha" },
    ];
    await open(() => ConfigPage(id("r1")), 2, { "/repos/r1": { ...(API["/repos/r1"] as object), checkouts } });
    expect(screen.getByText("D:/work/alpha").closest("li")).toHaveTextContent("desk");
    expect(screen.getByText("/home/x/alpha").closest("li")).toHaveTextContent("laptop");
  });

  it("the repo config of a single machine shows the path alone", async () => {
    await open(() => ConfigPage(id("r1")), 1);
    expect(screen.getByText("D:/work/alpha")).toBeInTheDocument();
    expect(screen.queryByText("desk")).toBeNull();
  });

  it("keeps the rows of two machines apart when their paths are equal", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const claim = { ...AGENT, sessionId: null, status: "paused" as const, clients: [] };
    render(<LivePanel data={live([claim, { ...claim, machineName: "laptop" }])} showMachine />);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("client names on Live", () => {
  const paused: LiveAgent = { ...AGENT, sessionId: null, worktreePath: "D:/work/reset", status: "paused", clients: [] };

  it("the page names every client of a worktree with one machine too, and shows — for none", async () => {
    await open(() => LivePage(), 1, { "/live": live([{ ...AGENT, clients: [CLAUDE, CURSOR] }, paused]) });
    const client = (worktree: string) => {
      const index = screen.getAllByRole("columnheader").findIndex((h) => h.textContent === "Client");
      return within(screen.getByText(worktree).closest("tr")!).getAllByRole("cell")[index]!;
    };
    expect(client("login")).toHaveTextContent(/^Claude Code, Cursor$/);
    expect(client("reset")).toHaveTextContent(/^—$/);
  });

  it("the panel names them on the agent's row, and says nothing for none", () => {
    render(<LivePanel data={live([{ ...AGENT, clients: [CLAUDE, CURSOR] }, paused])} showMachine={false} />);
    expect(within(screen.getByText("login").closest("li")!).getByText("Claude Code, Cursor")).toHaveAttribute(
      "title",
      "Claude Code 2.1.0, Cursor 1.0.0",
    );
    const row = screen.getByText("reset").closest("li")!;
    expect(row).not.toHaveTextContent("Claude Code");
    expect(row).not.toHaveTextContent("Unknown client");
  });
});

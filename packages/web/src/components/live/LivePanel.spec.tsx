import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { LiveAgent, LiveData, LiveRun } from "@/lib/api";
import { LivePanel } from "./LivePanel";

const PROMPTS = ["harness-dispatch", "harness-worker", "harness-start"];

const data = (agents: LiveAgent[], runs: LiveRun[]): LiveData => ({ agents, runs, readyToMerge: { total: 0, byRepo: {} } });

function agent(over: Partial<LiveAgent> = {}): LiveAgent {
  return {
    sessionId: "s1",
    repoId: "r1",
    repoName: "alpha",
    worktreePath: "D:/work/alpha-wt/login",
    machineName: "desk",
    clients: [],
    branch: "feat/login",
    status: "working",
    claim: { key: "F01", behavior: "Login works with email and password", state: "active" },
    pauseNote: null,
    progress: null,
    lastEvent: { name: "harness_run_verification", at: new Date(Date.now() - 2 * 60_000).toISOString(), ok: true },
    startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    ...over,
  };
}

function run(over: Partial<LiveRun> = {}): LiveRun {
  return {
    id: "run-1",
    repoId: "r1",
    worktreePath: "D:/work/alpha-wt/login",
    machineName: "desk",
    kind: "feature",
    command: "pnpm exec vitest run --project web",
    status: "running",
    elapsedMs: 72_000,
    featureKey: "F01",
    ...over,
  };
}

const clipboard = () => navigator as Navigator & { clipboard?: { writeText: (s: string) => Promise<void> } };

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

describe("LivePanel", () => {
  it("is headed 'Live'", () => {
    render(<LivePanel data={data([], [])} />);
    expect(screen.getByRole("complementary")).toHaveTextContent(/^Live/);
  });

  it("shows what the task's worktree has changed, and nothing when that is unknown", () => {
    const changedAt = new Date(Date.now() - 42_000).toISOString();
    const { rerender } = render(<LivePanel data={data([agent({ progress: { commits: 3, files: 12, changedAt } })], [])} />);
    expect(screen.getByText(/^3 commits · 12 files · changed 4\ds ago$/)).toBeInTheDocument();
    rerender(<LivePanel data={data([agent({ progress: null })], [])} />);
    expect(screen.queryByText(/commits|No changes/)).toBeNull();
  });

  it("with no agents says so and offers the three prompt chips", () => {
    render(<LivePanel data={data([], [])} />);
    expect(screen.getByText("No agents running")).toBeInTheDocument();
    for (const name of PROMPTS) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });

  it("copies a chip's prompt name and shows 'Copied'", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<LivePanel data={data([], [])} />);
    fireEvent.click(screen.getByRole("button", { name: "harness-worker" }));
    expect(writeText).toHaveBeenCalledWith("harness-worker");
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("does not crash when the clipboard is unavailable, and says so", async () => {
    expect(clipboard().clipboard).toBeUndefined();
    render(<LivePanel data={data([], [])} />);
    fireEvent.click(screen.getByRole("button", { name: "harness-start" }));
    expect(await screen.findByText("Copy unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Copied")).toBeNull();
    expect(screen.getByRole("button", { name: "harness-start" })).toBeInTheDocument();
  });

  it("says when the clipboard refuses the write", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<LivePanel data={data([], [])} />);
    fireEvent.click(screen.getByRole("button", { name: "harness-dispatch" }));
    expect(await screen.findByText("Copy unavailable")).toBeInTheDocument();
  });

  it("shows an orphaned claim with the 'Orphaned' pill", () => {
    render(
      <LivePanel
        data={data(
          [
            agent({
              sessionId: null,
              status: "orphaned",
              worktreePath: "C:\\work\\alpha-wt\\signup\\",
              branch: "feat/signup",
              claim: { key: "F02", behavior: "Signup form validates input", state: "active" },
              lastEvent: null,
              startedAt: null,
            }),
          ],
          [],
        )}
      />,
    );
    expect(screen.getByText("Orphaned")).toBeInTheDocument();
    expect(screen.getByText("signup")).toBeInTheDocument();
    expect(screen.getByText("Claimed, but no session is open")).toBeInTheDocument();
    expect(screen.queryByText("No agents running")).toBeNull();
  });

  it("shows a paused claim with a gray 'Paused' pill and its note, truncated with a title", () => {
    const note = "Tests for the reset email are half written; resume at the SMTP mock";
    render(
      <LivePanel
        data={data(
          [
            agent({
              sessionId: null,
              status: "paused",
              worktreePath: "D:/work/alpha-wt/reset",
              branch: "feat/reset",
              claim: { key: "F05", behavior: "Password reset email", state: "active" },
              pauseNote: note,
              lastEvent: null,
              startedAt: null,
            }),
          ],
          [],
        )}
      />,
    );
    const row = screen.getByText("reset").closest("li") as HTMLElement;
    expect(within(row).getByText("Paused")).toHaveClass("text-muted");
    const shown = within(row).getByText(note);
    expect(shown).toHaveClass("truncate");
    expect(shown).toHaveAttribute("title", note);
    expect(within(row).queryByText("Orphaned")).toBeNull();
    expect(within(row).queryByText("Claimed, but no session is open")).toBeNull();
  });

  it("shows each agent's worktree folder, branch, claim, pill and last event", () => {
    render(<LivePanel data={data([agent()], [])} />);
    const row = screen.getByText("login").closest("li") as HTMLElement;
    expect(within(row).getByText("feat/login")).toHaveClass("font-mono");
    expect(within(row).getByText("Working")).toBeInTheDocument();
    expect(within(row).getByText("F01")).toBeInTheDocument();
    expect(within(row).getByTitle("F01 Login works with email and password")).toBeInTheDocument();
    expect(within(row).getByText("harness_run_verification")).toBeInTheDocument();
    expect(within(row).getByText("2m ago")).toBeInTheDocument();
  });

  it("lists running commands with their elapsed time", () => {
    render(<LivePanel data={data([agent()], [run()])} />);
    expect(screen.getByText("Running")).toBeInTheDocument();
    const cmd = screen.getByText("pnpm exec vitest run --project web");
    expect(cmd).toHaveClass("font-mono");
    expect(cmd).toHaveAttribute("title", "pnpm exec vitest run --project web");
    expect(screen.getByText("1m 12s")).toBeInTheDocument();
  });
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillEntry, SkillSource } from "@/lib/api";
import { Marketplace, type MarketplaceActions } from "./Marketplace";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");

function entry(over: Partial<SkillSource["entries"][number]> & Pick<SkillSource["entries"][number], "dir" | "name">): SkillSource["entries"][number] {
  return {
    description: `${over.name} description`,
    files: [
      { path: "SKILL.md", size: 120 },
      { path: "scripts/run.sh", size: 40 },
    ],
    totalSize: 160,
    treeSha: `tree-${over.dir}`,
    tooLarge: false,
    installed: null,
    ...over,
  };
}

const KIT: SkillSource = {
  id: "src-kit",
  name: "kit",
  url: "https://github.com/acme/kit",
  owner: "acme",
  repo: "kit",
  ref: "main",
  path: "skills",
  catalogCommit: "abcdef0123456789",
  fetchedAt: "2026-12-22T11:58:00.000Z",
  warnings: [],
  entries: [
    entry({
      dir: "alpha",
      name: "alpha",
      description: "Use when debugging a failure",
      installed: { key: "kit:alpha", treeSha: "old-tree", updateAvailable: true },
    }),
    entry({ dir: "beta", name: "beta", description: "Write tests first" }),
    entry({ dir: "huge", name: "huge", description: "Too big to install", tooLarge: true }),
  ],
};

const ANTHROPIC: SkillSource = {
  id: "src-anthropic",
  name: "anthropic",
  url: "https://github.com/anthropics/skills/tree/main/skills",
  owner: "anthropics",
  repo: "skills",
  ref: "main",
  path: "skills",
  catalogCommit: null,
  fetchedAt: null,
  warnings: [],
  entries: [],
};

const ALPHA_ENTRY: SkillEntry = {
  ...KIT.entries[0]!,
  body: "# Alpha\n\nFollow this skill.",
};

function actions(over: Partial<MarketplaceActions> = {}): MarketplaceActions {
  return {
    addSource: vi.fn().mockResolvedValue({ ok: true, data: null }),
    refreshSource: vi.fn().mockResolvedValue({ ok: true, data: null }),
    removeSource: vi.fn().mockResolvedValue({ ok: true, data: null }),
    install: vi.fn().mockResolvedValue({ ok: true, data: null }),
    installAll: vi.fn().mockResolvedValue({ ok: true, data: null }),
    update: vi.fn().mockResolvedValue({ ok: true, data: null }),
    uninstall: vi.fn().mockResolvedValue({ ok: true, data: null }),
    loadEntry: vi.fn().mockResolvedValue({ ok: true, data: ALPHA_ENTRY }),
    ...over,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Marketplace", () => {
  it("renders a section per source with header text and skill cards", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    render(<Marketplace sources={[KIT, ANTHROPIC]} actions={actions()} />);

    expect(screen.getByText(/acme\/kit · skills · main @ abcdef0/)).toBeInTheDocument();
    expect(screen.getByText(/fetched 2m ago/)).toBeInTheDocument();
    expect(screen.getByText(/anthropics\/skills · skills · main/)).toBeInTheDocument();

    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.getByText("Use when debugging a failure")).toBeInTheDocument();
    expect(screen.getAllByText(/2 files ·/).length).toBeGreaterThan(0);
    expect(screen.getByText("Installed")).toBeInTheDocument();
  });

  it("loads the catalog when a source has never been fetched", async () => {
    const acts = actions();
    render(<Marketplace sources={[ANTHROPIC]} actions={acts} />);
    fireEvent.click(screen.getByRole("button", { name: "Load catalog" }));
    await waitFor(() => expect(acts.refreshSource).toHaveBeenCalledWith("src-anthropic"));
  });

  it("filters cards by the search box, case-insensitively", () => {
    render(<Marketplace sources={[KIT]} actions={actions()} />);
    fireEvent.change(screen.getByPlaceholderText("Search skills…"), { target: { value: "debug" } });
    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.queryByText("beta")).toBeNull();
    expect(screen.queryByText("huge")).toBeNull();
  });

  it("filters installed and update-available cards", () => {
    render(<Marketplace sources={[KIT]} actions={actions()} />);
    fireEvent.click(screen.getByRole("button", { name: "Installed (1)" }));
    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.queryByText("beta")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Updates (1)" }));
    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.queryByText("beta")).toBeNull();
  });

  it("calls install, install all, update and uninstall", async () => {
    const acts = actions();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Marketplace sources={[KIT]} actions={acts} />);

    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(acts.install).toHaveBeenCalledWith("src-kit", "beta", "abcdef0123456789"));

    fireEvent.click(screen.getByRole("button", { name: "Install all" }));
    await waitFor(() => expect(acts.installAll).toHaveBeenCalledWith("src-kit", "abcdef0123456789"));

    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(acts.update).toHaveBeenCalledWith("kit:alpha", "abcdef0123456789"));

    fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(acts.uninstall).toHaveBeenCalledWith("kit:alpha"));
    expect(confirm).toHaveBeenCalled();
  });

  it("does not uninstall when the confirm dialog is cancelled", async () => {
    const acts = actions();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Marketplace sources={[KIT]} actions={acts} />);
    fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(acts.uninstall).not.toHaveBeenCalled();
  });

  it("shows Too large and hides Install on an oversized skill", () => {
    render(<Marketplace sources={[KIT]} actions={actions()} />);
    const card = screen.getByText("huge").closest("article") ?? screen.getByText("huge").parentElement!;
    expect(within(card).getByText("Too large")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Install" })).toBeNull();
  });

  it("shows a failed action error under the control", async () => {
    const acts = actions({
      install: vi.fn().mockResolvedValue({ ok: false, error: "boom" }),
    });
    render(<Marketplace sources={[KIT]} actions={acts} />);
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(await screen.findByText("boom")).toBeInTheDocument();
  });

  it("submits the add-source form", async () => {
    const acts = actions();
    render(<Marketplace sources={[KIT]} actions={acts} />);
    fireEvent.change(screen.getByPlaceholderText("Paste a GitHub link…"), {
      target: { value: "https://github.com/acme/kit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add source" }));
    await waitFor(() => expect(acts.addSource).toHaveBeenCalledWith("https://github.com/acme/kit", undefined));
  });

  it("opens a modal that loads the entry and closes on Escape", async () => {
    const acts = actions();
    render(<Marketplace sources={[KIT]} actions={acts} />);
    fireEvent.click(screen.getByRole("button", { name: /alpha/ }));
    await waitFor(() => expect(acts.loadEntry).toHaveBeenCalledWith("src-kit", "alpha"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Alpha" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

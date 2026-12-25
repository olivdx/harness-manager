import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SidebarNav } from "./SidebarNav";
import { SearchBox } from "./SearchBox";
import { AutoRefresh } from "./AutoRefresh";
import { RepoSwitcher } from "./RepoSwitcher";
import { Breadcrumb } from "./Breadcrumb";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useRouter: vi.fn(),
  useSearchParams: vi.fn(),
}));

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };

function at(pathname: string, search = "") {
  vi.mocked(usePathname).mockReturnValue(pathname);
  vi.mocked(useSearchParams).mockReturnValue(
    new URLSearchParams(search) as unknown as ReturnType<typeof useSearchParams>,
  );
}

beforeEach(() => {
  vi.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
  at("/");
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("SidebarNav", () => {
  it("marks the item matching the pathname as the current page", () => {
    at("/repos/r1/merge");
    render(<SidebarNav activeRepoId="r1" />);
    const merge = screen.getByRole("link", { name: "Ready to merge" });
    expect(merge).toHaveAttribute("href", "/repos/r1/merge");
    expect(merge).toHaveAttribute("aria-current", "page");
    for (const name of ["Overview", "Live", "Tasks", "Sessions", "Docs", "Decisions", "Agents", "Config"]) {
      expect(screen.getByRole("link", { name })).not.toHaveAttribute("aria-current");
    }
  });

  it("highlights a section for its nested pages, and Overview only on /", () => {
    at("/repos/r1/docs/getting-started");
    const { unmount } = render(<SidebarNav activeRepoId="r1" />);
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
    unmount();

    at("/");
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  });

  it("renders the groups with their mono labels", () => {
    render(<SidebarNav activeRepoId="r1" />);
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.getByText("Repo")).toBeInTheDocument();
    expect(screen.getByText("Knowledge")).toBeInTheDocument();
  });

  it("renders repo items disabled, not as links, without an active repo", () => {
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Live" })).toHaveAttribute("href", "/live");
    for (const name of ["Tasks", "Ready to merge", "Sessions", "Docs", "Decisions", "Agents", "Config"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
      expect(screen.getByText(name).closest("[aria-disabled]")).toHaveAttribute("aria-disabled", "true");
    }
  });

  it("links Help to the README in a new tab", () => {
    render(<SidebarNav />);
    const help = screen.getByRole("link", { name: "Help" });
    expect(help).toHaveAttribute("href", "https://github.com/scriptkid23/harness-manager#readme");
    expect(help).toHaveAttribute("target", "_blank");
    expect(help).toHaveAttribute("rel", "noreferrer");
  });

  it("enables Marketplace and Secrets without an active repo, last under Knowledge", () => {
    render(<SidebarNav />);
    const marketplace = screen.getByRole("link", { name: "Marketplace" });
    expect(marketplace).toHaveAttribute("href", "/marketplace");
    expect(marketplace).not.toHaveAttribute("aria-disabled");
    const knowledge = screen.getByText("Knowledge");
    const group = knowledge.parentElement!;
    expect(within(group).getByRole("link", { name: "Marketplace" })).toBe(marketplace);
    const labels = within(group)
      .getAllByRole("link")
      .map((el) => el.textContent);
    expect(labels.slice(-2)).toEqual(["Marketplace", "Secrets"]);
    expect(within(group).getByRole("link", { name: "Secrets" })).toHaveAttribute("href", "/secrets");
  });
});

describe("SidebarNav: Machines", () => {
  it("links to the page without an active repo, and marks it as current", () => {
    at("/machines");
    render(<SidebarNav />);
    const link = screen.getByRole("link", { name: "Machines" });
    expect(link).toHaveAttribute("href", "/machines");
    expect(link).toHaveAttribute("aria-current", "page");
  });
});

describe("RepoSwitcher", () => {
  const repos = [
    { id: "r1", name: "alpha" },
    { id: "r2", name: "beta" },
  ];

  it("shows the active repo and navigates to the chosen one", () => {
    render(<RepoSwitcher repos={repos} activeRepoId="r1" />);
    const select = screen.getByRole("combobox", { name: "Repository" });
    expect(select).toHaveValue("r1");
    fireEvent.change(select, { target: { value: "r2" } });
    expect(router.push).toHaveBeenCalledWith("/repos/r2");
  });

  it("navigates to the overview when 'All repositories' is chosen", () => {
    render(<RepoSwitcher repos={repos} activeRepoId="r2" />);
    fireEvent.change(screen.getByRole("combobox", { name: "Repository" }), { target: { value: "" } });
    expect(router.push).toHaveBeenCalledWith("/");
  });
});

describe("SearchBox", () => {
  it("Enter sets ?q= on the current path and keeps other params", () => {
    at("/repos/r1", "filter=merge");
    render(<SearchBox />);
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: " login " } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/repos/r1?filter=merge&q=login");
  });

  it("Enter on an empty box clears q", () => {
    at("/repos/r1", "q=old&filter=merge");
    render(<SearchBox />);
    const box = screen.getByRole("searchbox");
    expect(box).toHaveValue("old");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/repos/r1?filter=merge");
  });

  it("Enter with no params left navigates to the bare path", () => {
    at("/live", "q=old");
    render(<SearchBox />);
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/live");
  });

  it.each([
    ["Ctrl+K", { ctrlKey: true }],
    ["⌘K", { metaKey: true }],
  ])("%s focuses the box", (_name, mods) => {
    render(<SearchBox />);
    const box = screen.getByRole("searchbox");
    expect(box).not.toHaveFocus();
    fireEvent.keyDown(window, { key: "k", ...mods });
    expect(box).toHaveFocus();
  });
});

describe("Breadcrumb", () => {
  const repoBase = [{ label: "Repos", href: "/" }, { label: "alpha", href: "/repos/r1" }];

  it("appends the page's crumbs to the layout's and marks the last as current", () => {
    at("/repos/r1/docs/getting-started");
    render(<Breadcrumb base={repoBase} />);
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(screen.getByRole("link", { name: "alpha" })).toHaveAttribute("href", "/repos/r1");
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/repos/r1/docs");
    const current = screen.getByText("getting-started");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveAttribute("title", "getting-started");
    expect(nav).toHaveTextContent("Repos•alpha•Docs•getting-started");
  });

  it("on the repo overview ends at the repo name", () => {
    at("/repos/r1");
    render(<Breadcrumb base={repoBase} />);
    expect(screen.queryByRole("link", { name: "alpha" })).toBeNull();
    expect(screen.getByText("alpha")).toHaveAttribute("aria-current", "page");
  });

  it("names a global page from its path", () => {
    at("/live");
    render(<Breadcrumb base={[]} />);
    expect(screen.getByText("Live")).toHaveAttribute("aria-current", "page");
  });
});

describe("AutoRefresh", () => {
  it("refreshes every interval and stops on unmount", () => {
    vi.useFakeTimers();
    const { unmount } = render(<AutoRefresh intervalMs={1000} />);
    vi.advanceTimersByTime(3000);
    expect(router.refresh).toHaveBeenCalledTimes(3);
    unmount();
    vi.advanceTimersByTime(5000);
    expect(router.refresh).toHaveBeenCalledTimes(3);
  });

  it("defaults to every 3 seconds", () => {
    vi.useFakeTimers();
    render(<AutoRefresh />);
    vi.advanceTimersByTime(2999);
    expect(router.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("skips refreshes while the tab is hidden and refreshes once when it is visible again", () => {
    vi.useFakeTimers();
    let state: DocumentVisibilityState = "visible";
    const visibility = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
    const show = (next: DocumentVisibilityState) => {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      const { unmount } = render(<AutoRefresh intervalMs={1000} />);
      vi.advanceTimersByTime(1000);
      expect(router.refresh).toHaveBeenCalledTimes(1);

      show("hidden");
      vi.advanceTimersByTime(10_000);
      expect(router.refresh).toHaveBeenCalledTimes(1);

      show("visible");
      expect(router.refresh).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1000);
      expect(router.refresh).toHaveBeenCalledTimes(3);

      unmount();
      show("hidden");
      show("visible");
      vi.advanceTimersByTime(5000);
      expect(router.refresh).toHaveBeenCalledTimes(3);
    } finally {
      visibility.mockRestore();
    }
  });
});

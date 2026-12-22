import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DocsTable } from "./DocsTable";
import type { DocListItem } from "@/lib/api";

const rows: DocListItem[] = [
  {
    id: "1",
    repoId: "r1",
    kind: "spec",
    slug: "older",
    title: "Older spec",
    trigger: null,
    featureKeys: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  },
  {
    id: "2",
    repoId: "r1",
    kind: "plan",
    slug: "newer",
    title: "Newer plan",
    trigger: null,
    featureKeys: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-02T00:00:00.000Z",
  },
];

describe("DocsTable", () => {
  it("shows Created and Updated headers and sorts by Updated desc first", () => {
    render(<DocsTable repoId="r1" rows={rows} />);
    expect(screen.getByRole("columnheader", { name: /Created/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Updated/ })).toBeInTheDocument();
    const titles = screen.getAllByRole("link").map((a) => a.textContent);
    expect(titles).toEqual(["Newer plan", "Older spec"]);
  });

  it("reorders by Created when its header is clicked", () => {
    render(<DocsTable repoId="r1" rows={rows} />);
    fireEvent.click(screen.getByRole("button", { name: /Created/ }));
    const titles = screen.getAllByRole("link").map((a) => a.textContent);
    expect(titles).toEqual(["Newer plan", "Older spec"]);
    fireEvent.click(screen.getByRole("button", { name: /Created/ }));
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Older spec", "Newer plan"]);
  });
});
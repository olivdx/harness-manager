import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DataTable } from "./DataTable";

interface Row {
  key: string;
  behavior: string;
  runs: number;
}

const columns = [
  {
    key: "task",
    header: "Task",
    truncate: true,
    render: (r: Row) => (
      <span>
        <strong>{r.key}</strong> {r.behavior}
      </span>
    ),
  },
  { key: "runs", header: "Runs", align: "right" as const, render: (r: Row) => r.runs },
];

describe("DataTable", () => {
  it("renders a header per column and a cell per row", () => {
    render(<DataTable columns={columns} rows={[{ key: "F01", behavior: "Login works", runs: 3 }]} empty="Nothing" />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Task", "Runs"]);
    expect(screen.getByRole("cell", { name: "3" })).toBeInTheDocument();
  });

  it("gives a truncating cell a title with the full text", () => {
    const behavior = "A very long behaviour description that will not fit in the column";
    render(<DataTable columns={columns} rows={[{ key: "F07", behavior, runs: 1 }]} empty="Nothing" />);
    const cell = screen.getByText(behavior).closest("td");
    expect(cell?.querySelector("[title]")).toHaveAttribute("title", `F07 ${behavior}`);
  });

  it("does not put a title on non-truncating cells", () => {
    render(<DataTable columns={columns} rows={[{ key: "F01", behavior: "x", runs: 42 }]} empty="Nothing" />);
    const cell = screen.getByRole("cell", { name: "42" });
    expect(cell.querySelector("[title]")).toBeNull();
    expect(cell).not.toHaveAttribute("title");
  });

  it("right-aligns columns with align: right", () => {
    render(<DataTable columns={columns} rows={[{ key: "F01", behavior: "x", runs: 42 }]} empty="Nothing" />);
    expect(screen.getByRole("cell", { name: "42" })).toHaveClass("text-right");
    expect(screen.getByRole("columnheader", { name: "Runs" })).toHaveClass("text-right");
  });

  it("keeps a row's DOM node when rows reorder, given rowKey", () => {
    const a = { key: "F01", behavior: "a", runs: 1 };
    const b = { key: "F02", behavior: "b", runs: 2 };
    const props = { columns, empty: "Nothing", rowKey: (r: Row) => r.key };
    const { rerender } = render(<DataTable {...props} rows={[a, b]} />);
    const rowOf = (key: string) => screen.getByText(key).closest("tr");
    const before = rowOf("F01");
    rerender(<DataTable {...props} rows={[b, a]} />);
    expect(rowOf("F01")).toBe(before);
    expect(screen.getAllByRole("row")[2]).toBe(before);
  });

  it("falls back to the row index without rowKey", () => {
    const a = { key: "F01", behavior: "a", runs: 1 };
    const b = { key: "F02", behavior: "b", runs: 2 };
    const { rerender } = render(<DataTable columns={columns} rows={[a, b]} empty="Nothing" />);
    const first = screen.getAllByRole("row")[1];
    rerender(<DataTable columns={columns} rows={[b, a]} empty="Nothing" />);
    expect(screen.getAllByRole("row")[1]).toBe(first);
    expect(first).toHaveTextContent("F02");
  });

  it("renders `empty` when there are no rows", () => {
    render(<DataTable columns={columns} rows={[]} empty={<p>No tasks yet</p>} />);
    expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});

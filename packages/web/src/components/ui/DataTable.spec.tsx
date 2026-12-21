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

  it("renders `empty` when there are no rows", () => {
    render(<DataTable columns={columns} rows={[]} empty={<p>No tasks yet</p>} />);
    expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RunsChart } from "./RunsChart";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useRouter: vi.fn(),
  useSearchParams: vi.fn(),
}));

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };

function at(pathname: string, search = "") {
  vi.mocked(usePathname).mockReturnValue(pathname);
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(search) as unknown as ReturnType<typeof useSearchParams>);
}

/** `n` consecutive UTC days ending 2026-12-21, oldest first, counts from `fn(i)`. */
function days(n: number, fn: (i: number) => { passed: number; failed: number } = () => ({ passed: 0, failed: 0 })) {
  return Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.UTC(2026, 11, 21 - (n - 1) + i)).toISOString().slice(0, 10),
    ...fn(i),
  }));
}

const columns = () => screen.getAllByRole("listitem");
function column(i: number): HTMLElement {
  const col = columns()[i];
  if (!col) throw new Error(`no column ${i}`);
  return col;
}
const squares = (col: HTMLElement, series: "passed" | "failed" | "empty") =>
  col.querySelectorAll(`[data-series="${series}"]`).length;
const filled = (col: HTMLElement) => squares(col, "passed") + squares(col, "failed");
const total = (series: "passed" | "failed" | "empty") => columns().reduce((n, c) => n + squares(c, series), 0);

beforeEach(() => {
  vi.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
  at("/repos/r1");
});

afterEach(() => vi.clearAllMocks());

describe("RunsChart", () => {
  it("renders one column of twelve squares per day", () => {
    render(<RunsChart data={days(14, (i) => ({ passed: i, failed: 1 }))} days={14} />);
    expect(columns()).toHaveLength(14);
    for (const col of columns()) expect(col.querySelectorAll("[data-series]")).toHaveLength(12);
  });

  it("renders 30 columns for the 30-day range", () => {
    render(<RunsChart data={days(30, () => ({ passed: 2, failed: 0 }))} days={30} />);
    expect(columns()).toHaveLength(30);
  });

  it("names each column with its date and both counts", () => {
    render(<RunsChart data={days(14, (i) => (i === 13 ? { passed: 3, failed: 1 } : { passed: 0, failed: 0 }))} days={14} />);
    expect(column(13)).toHaveAccessibleName("Dec 21: 3 passed, 1 failed");
    expect(column(0)).toHaveAccessibleName("Dec 8: 0 passed, 0 failed");
  });

  it("stacks passed squares from the bottom with failed above", () => {
    render(<RunsChart data={days(14, () => ({ passed: 2, failed: 1 }))} days={14} />);
    const cells = [...column(0).querySelectorAll("[data-series]")].map((c) => c.getAttribute("data-series"));
    // Cells are listed bottom-up.
    expect(cells.slice(0, 4)).toEqual(["passed", "passed", "failed", "empty"]);
  });

  it("hides the failed squares when 'Failed' is toggled off, keeping the passed ones", () => {
    render(<RunsChart data={days(14, (i) => ({ passed: i % 4, failed: (i % 3) + 1 }))} days={14} />);
    const passedBefore = total("passed");
    expect(total("failed")).toBeGreaterThan(0);

    const toggle = screen.getByRole("button", { name: "Failed" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(total("failed")).toBe(0);
    expect(total("passed")).toBe(passedBefore);

    fireEvent.click(toggle);
    expect(total("failed")).toBeGreaterThan(0);
  });

  it("hides the passed squares when 'Passed' is toggled off", () => {
    render(<RunsChart data={days(14, () => ({ passed: 3, failed: 2 }))} days={14} />);
    fireEvent.click(screen.getByRole("button", { name: "Passed" }));
    expect(total("passed")).toBe(0);
    expect(total("failed")).toBeGreaterThan(0);
  });

  it("never draws a column taller than twelve squares (up to 30 runs a day)", () => {
    const runs = [30, 0, 12, 29, 5, 18, 1, 24, 7, 13, 2, 26, 9, 15];
    const passed = (n: number) => Math.ceil((n * 2) / 3);
    render(<RunsChart data={days(14, (i) => ({ passed: passed(runs[i] ?? 0), failed: (runs[i] ?? 0) - passed(runs[i] ?? 0) }))} days={14} />);
    // max 30 → 3 runs per square: ceil(runs / 3) squares per column.
    expect(columns().map(filled)).toEqual(runs.map((r) => Math.ceil(r / 3)));
    for (const col of columns()) expect(filled(col)).toBeLessThanOrEqual(12);
  });

  it("fills all twelve rows when the busiest day is a multiple of twelve", () => {
    render(<RunsChart data={days(14, (i) => ({ passed: i === 3 ? 20 : 1, failed: i === 3 ? 4 : 0 }))} days={14} />);
    expect(filled(column(3))).toBe(12);
    expect(squares(column(3), "passed")).toBe(10);
    expect(squares(column(3), "failed")).toBe(2);
  });

  it("scales a 30-run day to fit: three runs per square, top tick 36", () => {
    render(<RunsChart data={days(14, (i) => (i === 7 ? { passed: 30, failed: 0 } : { passed: 6, failed: 3 }))} days={14} />);
    expect(filled(column(7))).toBe(10);
    expect(filled(column(0))).toBe(3);
    expect(screen.getByText("36")).toBeInTheDocument();
  });

  it("gives a small non-zero series at least one square", () => {
    render(<RunsChart data={days(14, (i) => (i === 0 ? { passed: 1, failed: 35 } : { passed: 0, failed: 0 }))} days={14} />);
    expect(squares(column(0), "passed")).toBe(1);
    expect(squares(column(0), "failed")).toBe(11);
  });

  it("renders the empty grid, axes included, when every day is zero", () => {
    render(<RunsChart data={days(14)} days={14} />);
    expect(columns()).toHaveLength(14);
    expect(total("passed") + total("failed")).toBe(0);
    expect(total("empty")).toBe(14 * 12);
    for (const tick of ["0", "4", "8", "12"]) expect(screen.getByText(tick)).toBeInTheDocument();
    expect(screen.getByText("Dec 21")).toBeInTheDocument();
  });

  it("shows the date and counts in a tooltip on hover", () => {
    render(<RunsChart data={days(14, () => ({ passed: 5, failed: 2 }))} days={14} />);
    const col = column(2);
    fireEvent.pointerEnter(col);
    const tip = within(col).getByRole("tooltip");
    expect(tip).toHaveTextContent("Dec 10");
    expect(tip).toHaveTextContent("5 passed");
    expect(tip).toHaveTextContent("2 failed");
    fireEvent.pointerLeave(col);
    expect(within(col).queryByRole("tooltip")).toBeNull();
  });

  it("navigates to ?days= when the range changes, keeping other params", () => {
    at("/repos/r1", "q=login&filter=merge");
    render(<RunsChart data={days(14)} days={14} />);
    const range = screen.getByRole("combobox", { name: "Range" });
    expect(range).toHaveValue("14");
    fireEvent.change(range, { target: { value: "30" } });
    expect(router.push).toHaveBeenCalledWith("/repos/r1?q=login&filter=merge&days=30", { scroll: false });
  });
});

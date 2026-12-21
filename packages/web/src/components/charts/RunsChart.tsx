"use client";

import { useState, type KeyboardEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown } from "lucide-react";
import type { RunStatDay } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Card } from "@/components/ui/Card";

/** Squares per column: the busiest day fills at most this many. */
const ROWS = 12;
const TICK_ROWS = [12, 8, 4, 0];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const grouped = new Intl.NumberFormat("en-US");

type Series = "passed" | "failed";

// Passed is the series the chart is about (accent); failed recedes in the de-emphasis gray.
// Checked with the dataviz validator on the panel surface: CVD ΔE ≥ 21 between the two, both ≥ 3:1.
const FILL: Record<Series | "empty", string> = { passed: "bg-accent", failed: "bg-muted/70", empty: "bg-panel-2/60" };
const SERIES: Array<{ key: Series; label: string }> = [
  { key: "passed", label: "Passed" },
  { key: "failed", label: "Failed" },
];

/** "2026-12-08" → "Dec 8". The date is already a UTC day, so no time zone applies. */
function dayLabel(date: string): string {
  const [, month = 0, day = 0] = date.split("-").map(Number);
  return `${MONTHS[month - 1] ?? "?"} ${day}`;
}

/**
 * One column's squares: ceil(total / unit) in all, split between the series in proportion.
 * A non-zero series keeps at least one square when the column has two or more.
 */
function split(day: RunStatDay, unit: number): Record<Series, number> {
  const total = day.passed + day.failed;
  const squares = Math.ceil(total / unit);
  if (squares === 0) return { passed: 0, failed: 0 };
  let passed = Math.round((squares * day.passed) / total);
  if (squares >= 2) {
    if (day.passed > 0 && passed === 0) passed = 1;
    if (day.failed > 0 && passed === squares) passed = squares - 1;
  }
  return { passed, failed: squares - passed };
}

/**
 * "Verification runs" dot-matrix chart: one column of twelve squares per day, passed runs in the
 * accent from the bottom, failed runs in gray above. One square stands for ceil(max / 12) runs.
 * The legend buttons hide a series (the scale stays put); the range select sets `?days=`.
 */
export function RunsChart({ data, days }: { data: RunStatDay[]; days: 14 | 30 }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [shown, setShown] = useState<Record<Series, boolean>>({ passed: true, failed: true });
  const [active, setActive] = useState<number | null>(null);
  const [focusable, setFocusable] = useState(Math.max(0, data.length - 1));

  const max = Math.max(0, ...data.map((d) => d.passed + d.failed));
  const unit = Math.max(1, Math.ceil(max / ROWS));
  const labelEvery = data.length > 14 ? 7 : 3;
  const tabStop = Math.min(focusable, data.length - 1);

  function setRange(value: string) {
    const next = new URLSearchParams(params.toString());
    next.set("days", value);
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  }

  /** Arrow keys, Home and End move focus between columns (one tab stop for the whole chart). */
  function onColumnKey(e: KeyboardEvent<HTMLLIElement>, i: number) {
    const keys: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: data.length - 1 };
    const to = keys[e.key];
    if (to === undefined || to < 0 || to >= data.length) return;
    e.preventDefault();
    (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
  }

  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3.5">
        <h2 className="mr-auto text-[15px] font-medium text-fg">Verification runs</h2>
        {SERIES.map((s) => (
          <button
            key={s.key}
            type="button"
            aria-pressed={shown[s.key]}
            onClick={() => setShown((v) => ({ ...v, [s.key]: !v[s.key] }))}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-[12px] font-medium transition-colors",
              shown[s.key] ? "bg-panel-2 text-fg" : "text-muted hover:text-fg",
            )}
          >
            <span
              aria-hidden
              className={cn("size-2.5 rounded-[3px]", shown[s.key] ? FILL[s.key] : "border border-muted/60")}
            />
            {s.label}
          </button>
        ))}
        <div className="relative">
          <select
            aria-label="Range"
            value={String(days)}
            onChange={(e) => setRange(e.currentTarget.value)}
            className="h-7 cursor-pointer appearance-none rounded-md border border-border bg-panel pl-2.5 pr-7 text-[12px] font-medium text-fg outline-none transition-colors hover:bg-panel-2 focus-visible:border-accent"
          >
            <option value="14">14 days</option>
            <option value="30">30 days</option>
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted"
            strokeWidth={1.75}
          />
        </div>
      </div>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 pb-4 pt-5">
        <div aria-hidden className="relative w-9 font-mono text-[11px] leading-none tabular-nums text-muted">
          {TICK_ROWS.map((r) => (
            <span key={r} className="absolute right-0 -translate-y-1/2" style={{ top: `${((ROWS - r) / ROWS) * 100}%` }}>
              {grouped.format(r * unit)}
            </span>
          ))}
        </div>

        <ol aria-label={`Verification runs per day, last ${data.length} days`} className="flex min-w-0">
          {data.map((day, i) => {
            const squares = split(day, unit);
            const passed = shown.passed ? squares.passed : 0;
            const failed = shown.failed ? squares.failed : 0;
            return (
              <li
                key={day.date}
                aria-label={`${dayLabel(day.date)}: ${day.passed} passed, ${day.failed} failed`}
                tabIndex={i === tabStop ? 0 : -1}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive((a) => (a === i ? null : a))}
                onFocus={() => {
                  setActive(i);
                  setFocusable(i);
                }}
                onBlur={() => setActive((a) => (a === i ? null : a))}
                onKeyDown={(e) => onColumnKey(e, i)}
                className={cn(
                  "relative flex flex-1 cursor-default flex-col-reverse items-center gap-0.75 rounded-[3px]",
                  active === i && "bg-panel-2/50",
                )}
              >
                {Array.from({ length: ROWS }, (_, r) => {
                  const series = r < passed ? "passed" : r < passed + failed ? "failed" : "empty";
                  return (
                    <span
                      key={r}
                      data-series={series}
                      className={cn("aspect-square w-full max-w-3 rounded-xs", FILL[series])}
                    />
                  );
                })}
                {active === i ? (
                  <div
                    role="tooltip"
                    className={cn(
                      "pointer-events-none absolute top-0 z-10 flex flex-col gap-1 whitespace-nowrap rounded-lg border border-border bg-panel-2 px-2.5 py-2 text-[12px] shadow-lg",
                      // Beside the column, on the side with more room, so it never covers the controls.
                      i < data.length / 2 ? "left-full ml-1.5" : "right-full mr-1.5",
                    )}
                  >
                    <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted">
                      {dayLabel(day.date)}
                    </span>
                    {SERIES.map((s) => (
                      <span key={s.key} className="flex items-center gap-2">
                        <span aria-hidden className={cn("h-0.5 w-2.5 rounded-full", FILL[s.key])} />
                        <span className="font-medium tabular-nums text-fg">{day[s.key]}</span>{" "}
                        <span className="text-muted">{s.label.toLowerCase()}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>

        <div aria-hidden className="col-start-2 flex h-4 font-mono text-[11px] text-muted">
          {data.map((day, i) => (
            <span key={day.date} className="relative flex-1">
              {(data.length - 1 - i) % labelEvery === 0 ? (
                <span className="absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap">{dayLabel(day.date)}</span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
    </Card>
  );
}

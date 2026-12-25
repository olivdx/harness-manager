import { Fragment, isValidElement, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface Column<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  render(row: T): ReactNode;
  /** Clip to one line with an ellipsis; the cell's full text goes in its `title`. */
  truncate?: boolean;
  /** When set with `onSort`, the header toggles sorting by this key. */
  sortKey?: string;
}

export interface TableSort {
  key: string;
  desc: boolean;
}

/** Plain text of a rendered cell, for the hover title of a truncated cell. */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Table in the dashboard style: a filled header band with Geist Mono uppercase headers,
 * hairline row dividers. Renders `empty` in a full-width row when `rows` is empty.
 * `rowKey` gives each row a stable React key (e.g. its id) so rows keep their DOM nodes when an
 * auto-refresh reorders them; without it rows are keyed by index.
 */
export function DataTable<T>({
  columns,
  rows,
  empty,
  rowKey,
  detail,
  sort,
  onSort,
}: {
  columns: Array<Column<T>>;
  rows: T[];
  empty: ReactNode;
  rowKey?: (row: T) => string;
  /** A full-width line under the row, for example a list that belongs to it; null for none. */
  detail?: (row: T) => ReactNode;
  sort?: TableSort;
  onSort?: (key: string) => void;
}) {
  const right = (c: Column<T>) => c.align === "right";
  return (
    <table className="w-full border-separate border-spacing-0 text-sm">
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              className={cn(
                "whitespace-nowrap bg-panel-2 px-3 py-2 font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-muted",
                "first:rounded-l-lg last:rounded-r-lg",
                right(c) ? "text-right" : "text-left",
              )}
            >
              {c.sortKey && onSort ? (
                <button
                  type="button"
                  onClick={() => onSort(c.sortKey!)}
                  className={cn(
                    "inline-flex items-center gap-1 transition-colors hover:text-fg",
                    sort?.key === c.sortKey && "text-fg",
                  )}
                >
                  {c.header}
                  {sort?.key === c.sortKey ? <span aria-hidden>{sort.desc ? "\u2193" : "\u2191"}</span> : null}
                  <span className="sr-only">
                    {sort?.key === c.sortKey ? (sort.desc ? ", sorted newest first" : ", sorted oldest first") : ", sort"}
                  </span>
                </button>
              ) : (
                c.header
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="px-3 py-6 text-center text-muted">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((row, i) => {
            const below = detail?.(row) ?? null;
            return (
              <Fragment key={rowKey ? rowKey(row) : i}>
                <tr className="group">
                  {columns.map((c) => {
                    const content = c.render(row);
                    return (
                      <td
                        key={c.key}
                        className={cn(
                          "h-12 px-3 align-middle text-fg",
                          below === null && "border-b border-border group-last:border-b-0",
                          right(c) ? "text-right tabular-nums" : "text-left",
                          c.truncate ? "w-full max-w-0" : "whitespace-nowrap",
                        )}
                      >
                        {c.truncate ? (
                          <div className="truncate" title={oneLine(textOf(content))}>
                            {content}
                          </div>
                        ) : (
                          content
                        )}
                      </td>
                    );
                  })}
                </tr>
                {below === null ? null : (
                  <tr className="group">
                    <td colSpan={columns.length} className="border-b border-border px-3 group-last:border-b-0">
                      {below}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })
        )}
      </tbody>
    </table>
  );
}

"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { DocListItem } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column, type TableSort } from "@/components/ui/DataTable";
import { MonoLabel } from "@/components/ui/MonoLabel";

type DocSortKey = "createdAt" | "updatedAt";

function compareDocs(a: DocListItem, b: DocListItem, { key, desc }: TableSort): number {
  const mul = desc ? -1 : 1;
  const av = Date.parse(a[key as DocSortKey]);
  const bv = Date.parse(b[key as DocSortKey]);
  if (!Number.isNaN(av) && !Number.isNaN(bv) && av !== bv) return mul * (av - bv);
  return a.slug.localeCompare(b.slug);
}

function columns(repoId: string): Array<Column<DocListItem>> {
  return [
    {
      key: "title",
      header: "Title",
      render: (d) => (
        <Link
          href={`/repos/${encodeURIComponent(repoId)}/docs/${encodeURIComponent(d.slug)}`}
          title={d.title}
          className="block max-w-80 truncate font-medium text-fg transition-colors hover:text-accent"
        >
          {d.title}
        </Link>
      ),
    },
    { key: "kind", header: "Kind", render: (d) => <MonoLabel className="tracking-[0.08em]">{d.kind}</MonoLabel> },
    {
      key: "trigger",
      header: "Trigger",
      truncate: true,
      render: (d) => (d.trigger ? <span className="text-fg/80">{d.trigger}</span> : <span className="text-muted">—</span>),
    },
    {
      key: "createdAt",
      header: "Created",
      align: "right",
      sortKey: "createdAt",
      render: (d) => (
        <span className="text-muted" title={d.createdAt}>
          {relativeTime(d.createdAt)}
        </span>
      ),
    },
    {
      key: "updatedAt",
      header: "Updated",
      align: "right",
      sortKey: "updatedAt",
      render: (d) => (
        <span className="text-muted" title={d.updatedAt}>
          {relativeTime(d.updatedAt)}
        </span>
      ),
    },
  ];
}

/** Docs list with sortable Created / Updated columns (newest first by default on Updated). */
export function DocsTable({ repoId, rows }: { repoId: string; rows: DocListItem[] }) {
  const [sort, setSort] = useState<TableSort>({ key: "updatedAt", desc: true });
  const sorted = useMemo(() => [...rows].sort((a, b) => compareDocs(a, b, sort)), [rows, sort]);

  const onSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, desc: !prev.desc } : { key, desc: true }));
  };

  return (
    <Card className="p-2.5">
      <DataTable
        columns={columns(repoId)}
        rows={sorted}
        rowKey={(d) => d.id}
        empty="No docs yet"
        sort={sort}
        onSort={onSort}
      />
    </Card>
  );
}
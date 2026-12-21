"use client";

import { useRouter } from "next/navigation";
import { ChevronsUpDown } from "lucide-react";

/** Repo picker under the sidebar title: choosing a repo opens /repos/<id>; "All repositories" opens /. */
export function RepoSwitcher({
  repos,
  activeRepoId,
}: {
  repos: Array<{ id: string; name: string }>;
  activeRepoId?: string;
}) {
  const router = useRouter();
  return (
    <div className="relative">
      <select
        aria-label="Repository"
        value={activeRepoId ?? ""}
        onChange={(e) => {
          const id = e.currentTarget.value;
          router.push(id ? `/repos/${encodeURIComponent(id)}` : "/");
        }}
        className="h-9 w-full cursor-pointer appearance-none truncate rounded-lg border border-border bg-panel pl-3 pr-8 text-[13px] font-medium text-fg outline-none transition-colors hover:bg-panel-2 focus-visible:border-accent"
      >
        <option value="">All repositories</option>
        {repos.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <ChevronsUpDown
        aria-hidden
        className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted"
        strokeWidth={1.75}
      />
    </div>
  );
}

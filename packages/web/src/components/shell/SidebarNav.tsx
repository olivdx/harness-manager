"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Bot,
  CircleHelp,
  FileText,
  GitMerge,
  History,
  KeyRound,
  LayoutGrid,
  ListChecks,
  Monitor,
  Scale,
  Settings,
  Store,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { MonoLabel } from "@/components/ui/MonoLabel";

export const HELP_URL = "https://github.com/scriptkid23/harness-manager#readme";

interface Item {
  label: string;
  icon: LucideIcon;
  /** Absolute path, or a path under /repos/<activeRepoId> when `repo` is set. */
  path: string;
  repo?: boolean;
  external?: boolean;
}

interface Group {
  label?: string;
  items: Item[];
  bottom?: boolean;
}

const GROUPS: Group[] = [
  {
    items: [
      { label: "Overview", icon: LayoutGrid, path: "/" },
      { label: "Live", icon: Activity, path: "/live" },
      { label: "Machines", icon: Monitor, path: "/machines" },
    ],
  },
  {
    label: "Repo",
    items: [
      { label: "Tasks", icon: ListChecks, path: "/tasks", repo: true },
      { label: "Ready to merge", icon: GitMerge, path: "/merge", repo: true },
      { label: "Sessions", icon: History, path: "/sessions", repo: true },
    ],
  },
  {
    label: "Knowledge",
    items: [
      { label: "Docs", icon: FileText, path: "/docs", repo: true },
      { label: "Decisions", icon: Scale, path: "/decisions", repo: true },
      { label: "Agents", icon: Bot, path: "/agents", repo: true },
      { label: "Marketplace", icon: Store, path: "/marketplace" },
      { label: "Secrets", icon: KeyRound, path: "/secrets" },
    ],
  },
  {
    bottom: true,
    items: [
      { label: "Config", icon: Settings, path: "/config", repo: true },
      { label: "Help", icon: CircleHelp, path: HELP_URL, external: true },
    ],
  },
];

const ROW =
  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

/** `/` matches only itself; any other href also matches its nested pages. */
function matches(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The sidebar menu; highlights the item for the current path (the longest matching href). */
export function SidebarNav({ activeRepoId }: { activeRepoId?: string }) {
  const pathname = usePathname() ?? "/";
  const hrefOf = (item: Item): string | null => {
    if (item.external || !item.repo) return item.path;
    return activeRepoId ? `/repos/${encodeURIComponent(activeRepoId)}${item.path}` : null;
  };
  const current = GROUPS.flatMap((g) => g.items)
    .map(hrefOf)
    .filter((h): h is string => h !== null && !h.startsWith("http") && matches(pathname, h))
    .sort((a, b) => b.length - a.length)[0];

  return (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pb-3">
      {GROUPS.map((group, gi) => (
        <div key={group.label ?? `group-${gi}`} className={cn("flex flex-col gap-0.5", group.bottom && "mt-auto")}>
          {group.label ? <MonoLabel className="mb-1.5 px-2.5">{group.label}</MonoLabel> : null}
          {group.items.map((item) => {
            const href = hrefOf(item);
            const Icon = item.icon;
            if (href === null) {
              return (
                <span key={item.label} aria-disabled="true" className={cn(ROW, "cursor-not-allowed text-muted/45")}>
                  <Icon aria-hidden />
                  {item.label}
                </span>
              );
            }
            const active = href === current;
            const look = cn(
              ROW,
              "transition-colors",
              active ? "bg-panel-2 font-medium text-fg" : "text-fg/70 hover:bg-panel-2/60 hover:text-fg",
            );
            if (item.external) {
              return (
                <a key={item.label} href={href} target="_blank" rel="noreferrer" className={look}>
                  <Icon aria-hidden />
                  {item.label}
                </a>
              );
            }
            return (
              <Link key={item.label} href={href} aria-current={active ? "page" : undefined} className={look}>
                <Icon aria-hidden />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

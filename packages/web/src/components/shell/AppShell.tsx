import type { ReactNode } from "react";
import { Sidebar, type ShellRepo } from "./Sidebar";
import { TopBar, type Crumb } from "./TopBar";

/**
 * Three-column dashboard frame: sidebar (240px) on the backdrop, then a bordered content frame
 * holding the TopBar + scrolling main column and the right column. `right` is a <RightPanel>
 * (e.g. the Live panel); it is hidden below the xl breakpoint.
 */
export function AppShell({
  repos,
  activeRepoId,
  breadcrumb,
  right,
  children,
}: {
  repos: ShellRepo[];
  activeRepoId?: string;
  breadcrumb: Crumb[];
  right: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-screen overflow-hidden bg-bg text-fg">
      <Sidebar repos={repos} activeRepoId={activeRepoId} />
      <div className="flex min-w-0 flex-1 py-2 pr-2">
        <div className="flex min-w-0 flex-1 overflow-hidden rounded-card border border-border bg-panel">
          <div className="flex min-w-0 flex-1 flex-col">
            <TopBar breadcrumb={breadcrumb} />
            <main className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</main>
          </div>
          {right}
        </div>
      </div>
    </div>
  );
}

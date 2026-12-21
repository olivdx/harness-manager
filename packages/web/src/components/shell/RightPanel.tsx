import type { ReactNode } from "react";

/**
 * The right column of the AppShell: a header bar level with the TopBar, over a scrolling body.
 * Content panels (the Live panel) render inside it and pass it as AppShell's `right`.
 */
export function RightPanel({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <aside className="hidden w-[360px] shrink-0 flex-col border-l border-border xl:flex">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-5 text-[13px] font-medium text-fg">
        {header}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}

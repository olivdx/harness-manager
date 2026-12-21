import type { ReactNode } from "react";

/** Centred empty state: an icon in a ring, a title and an optional line of help below. */
export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <span
        aria-hidden
        className="flex size-11 items-center justify-center rounded-full border border-border bg-panel text-accent [&_svg]:size-5 [&_svg]:stroke-[1.75]"
      >
        {icon}
      </span>
      <p className="text-base font-medium text-fg">{title}</p>
      {children ? <div className="max-w-xs text-sm text-muted">{children}</div> : null}
    </div>
  );
}

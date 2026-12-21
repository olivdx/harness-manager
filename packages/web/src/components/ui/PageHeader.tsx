import type { ReactNode } from "react";

/** A page's title row: the title with an optional pill beside it, a muted line below, actions on the right. */
export function PageHeader({
  title,
  badge,
  description,
  children,
}: {
  title: string;
  badge?: ReactNode;
  description?: ReactNode;
  /** Right-aligned actions, e.g. a <Button>. */
  children?: ReactNode;
}) {
  return (
    <header className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-xl font-semibold tracking-tight text-fg" title={title}>
            {title}
          </h1>
          {badge}
        </div>
        {description ? <div className="text-sm text-muted">{description}</div> : null}
      </div>
      {children}
    </header>
  );
}

// Breadcrumb trail for the TopBar. A layout gives the crumbs it knows (Repos • <repo name>); the
// page's own crumbs come from its path, since a page cannot pass props up to its layout.

export interface Crumb {
  label: string;
  href?: string;
}

/** Labels of the pages under /repos/<id>/, as the sidebar names them. */
const REPO_PAGES: Record<string, string> = {
  tasks: "Tasks",
  merge: "Ready to merge",
  sessions: "Sessions",
  docs: "Docs",
  decisions: "Decisions",
  agents: "Agents",
  config: "Config",
};

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The crumbs a page adds after its layout's: "/" → Overview; "/live" → Live; "/runs/<id>" → Run • <id>;
 * "/repos/<id>/merge" → Ready to merge; "/repos/<id>/docs/<slug>" → Docs (linked) • <slug>.
 * The repo overview adds none: the layout's repo name is its last crumb.
 */
export function pageCrumbs(pathname: string): Crumb[] {
  const raw = pathname.split("/").filter(Boolean);
  const [first, second, third, ...rest] = raw;
  if (first === undefined) return [{ label: "Overview" }];
  if (first === "live" && second === undefined) return [{ label: "Live" }];
  if (first === "marketplace" && second === undefined) return [{ label: "Marketplace" }];
  if (first === "machines" && second === undefined) return [{ label: "Machines" }];
  if (first === "secrets" && second === undefined) return [{ label: "Secrets" }];
  if (first === "sessions" && second !== undefined) return [{ label: "Session" }, { label: decode(second) }];
  if (first === "runs" && second !== undefined) return [{ label: "Run" }, { label: decode(second) }];
  if (first !== "repos" || second === undefined || third === undefined) return [];

  const label = REPO_PAGES[third];
  if (!label) return [];
  if (rest.length === 0) return [{ label }];
  return [{ label, href: `/repos/${second}/${third}` }, { label: rest.map(decode).join("/") }];
}

/** " · desk" after a worktree. Renders nothing unless `show`: with a single machine its name says nothing. */
export function MachineName({ name, show }: { name: string | null; show: boolean }) {
  if (!show || !name) return null;
  return <span className="font-sans font-normal text-muted"> · {name}</span>;
}

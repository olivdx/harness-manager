/** `https://`, `http://`, `ssh://` or `git://`, with optional credentials and port. Captures host and path. */
const URL_FORM = /^(?:https?|ssh|git):\/\/(?:[^/]*@)?([^/:]+)(?::[0-9]+)?\/+(.+)$/i;
/** `[user@]host:path`. The host has 2+ characters, so a Windows drive letter is never taken for one. */
const SCP_FORM = /^(?:[^/@:\\]+@)?([^/:@\\]{2,}):\/*([^/\\].*)$/;
const TAIL = /(\.git)?\/*$/;

/**
 * The hosted project a remote URL names, as lowercase `host/group/project`: the same for HTTPS and
 * SSH, without credentials, port or `.git`. Null when there is no remote or it is a local path.
 */
export function remoteProjectKey(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  const m = URL_FORM.exec(remoteUrl) ?? (remoteUrl.includes("://") ? null : SCP_FORM.exec(remoteUrl));
  return m ? `${m[1]}/${m[2]!.replace(TAIL, "")}`.toLowerCase() : null;
}

/** Starts the key of every repo without a hosted remote, whatever its machine. */
export const PATH_PREFIX = "path:";

/** The key of a repo without a hosted remote: its machine and its main checkout there (as that machine gave it). */
export function pathProjectKey(machineId: string, mainCheckoutPath: string): string {
  return `${PATH_PREFIX}${machineId}:${mainCheckoutPath}`;
}

export function isPathKey(projectKey: string): boolean {
  return projectKey.startsWith(PATH_PREFIX);
}

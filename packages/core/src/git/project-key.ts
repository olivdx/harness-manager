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

/** The key of a repo without a hosted remote: its main checkout (a normalized path). */
export function pathProjectKey(mainCheckoutPath: string): string {
  return `path:${mainCheckoutPath}`;
}

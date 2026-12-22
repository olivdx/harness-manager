/**
 * Hostnames the dashboard answers to, on any port (loopback names only, like the host server's API). Anything else is
 * refused in src/proxy.ts, so a DNS-rebinding page (a foreign name that resolves to 127.0.0.1)
 * cannot read the dashboard, which shows run output.
 */
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

/** The hostname of a Host header (`name`, `name:port`, `[v6]`, `[v6]:port`, bare `::1`), lowercased; null when malformed. */
function hostnameOf(host: string): string | null {
  const h = host.trim().toLowerCase();
  if (h === "") return null;
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    return rest === "" || /^:\d+$/.test(rest) ? h.slice(1, end) : null;
  }
  const parts = h.split(":");
  if (parts.length === 1) return h;
  if (parts.length === 2) return /^\d+$/.test(parts[1]!) ? parts[0]! : null;
  return h; // unbracketed IPv6 such as ::1
}

/** True when a request's Host header names an allowed hostname; a missing Host is refused. */
export function isAllowedHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const name = hostnameOf(host);
  return name !== null && ALLOWED_HOSTNAMES.has(name);
}

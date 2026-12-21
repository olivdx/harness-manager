/**
 * Hostnames the harness server answers to, on any port: loopback, plus `host.docker.internal`, the
 * name the dashboard container calls the host by. Anything else is refused, so a DNS-rebinding page
 * (a foreign name resolving to 127.0.0.1) cannot reach the API or the MCP endpoint.
 */
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "host.docker.internal"]);

/** Hostnames a browser Origin may carry (URL.hostname keeps IPv6 brackets). */
const ALLOWED_ORIGIN_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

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

export function isAllowedHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = hostnameOf(host);
  return name !== null && ALLOWED_HOSTNAMES.has(name);
}

/** No Origin (a non-browser client) is allowed; otherwise it must be an http(s) loopback origin. */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (origin === undefined) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // "null", "" and other opaque origins
  }
  return (url.protocol === "http:" || url.protocol === "https:") && ALLOWED_ORIGIN_HOSTNAMES.has(url.hostname);
}

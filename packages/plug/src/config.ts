import { defaultMaxParallelRuns } from "@harness/core/machine";

const DEFAULT_URL = "http://127.0.0.1:4000";

export interface PlugConfig {
  /** The centre's address, without a slash at the end; MCP is at `${url}/mcp`. */
  url: string;
  key: string;
  maxParallelRuns: number;
}

/** A setting that the user has to change; its message is meant for them and never contains the key. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

export function readConfig(env: Record<string, string | undefined>): PlugConfig {
  const key = env.HARNESS_KEY?.trim() ?? "";
  const howTo = "Issue a key for this machine on the dashboard's Machines page and set it as HARNESS_KEY in this client's configuration of harness-mcp.";
  if (key === "") throw new ConfigError(`HARNESS_KEY is not set. ${howTo}`);
  if (!/^[\x21-\x7e]+$/.test(key)) throw new ConfigError(`HARNESS_KEY contains characters that no key has. ${howTo}`);
  const runs = env.HARNESS_MAX_PARALLEL_RUNS?.trim() ?? "";
  return {
    url: centreUrl(env.HARNESS_CENTRE_URL?.trim() || DEFAULT_URL),
    key,
    maxParallelRuns: /^[1-9]\d*$/.test(runs) ? Number(runs) : defaultMaxParallelRuns(),
  };
}

function centreUrl(raw: string): string {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    // Reported below, together with an address that is a URL but not one of a centre.
  }
  if (!url || !/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "") {
    throw new ConfigError(`HARNESS_CENTRE_URL must be the centre's address, like ${DEFAULT_URL}, without a user name or password.`);
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

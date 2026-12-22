import { HarnessError } from "../errors.js";

export interface ParsedGithubUrl {
  owner: string;
  repo: string;
  /** Segments after `/tree/` (ref, then path), or [] for a bare repo URL. */
  tail: string[];
}

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function invalid(url: string, why: string): HarnessError {
  return new HarnessError({
    code: "VALIDATION",
    error: `Not a GitHub repo link: ${url}`,
    why,
    fix: "Paste a link like https://github.com/<owner>/<repo> or https://github.com/<owner>/<repo>/tree/<branch>/<folder>.",
  });
}

/** Accepts only https://github.com/<owner>/<repo>[.git][/tree/<ref>/<path>]; query and fragment are ignored. */
export function parseGithubUrl(url: string): ParsedGithubUrl {
  // URL() resolves "." and ".." segments silently (…/tree/main/../x → …/tree/x): refuse them on the raw text.
  const rawPath = url.trim().split(/[?#]/, 1)[0]!;
  if (/\/(?:\.|%2e){1,2}(?=\/|$)/i.test(rawPath)) throw invalid(url, "The link contains a . or .. folder segment.");
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw invalid(url, "The text is not a URL.");
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port !== "") {
    throw invalid(url, "Only public repositories on https://github.com are supported.");
  }
  let parts: string[];
  try {
    parts = u.pathname.split("/").filter((p) => p.length > 0).map((p) => decodeURIComponent(p));
  } catch {
    throw invalid(url, "The link contains a malformed escape sequence.");
  }
  if (parts.length < 2) throw invalid(url, "The link names no repository.");
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/, "");
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(repo)) throw invalid(url, "The owner or repository name is not valid.");
  const rest = parts.slice(2);
  if (rest.length === 0) return { owner, repo, tail: [] };
  if (rest[0] !== "tree" || rest.length < 2) {
    throw invalid(url, "Only repository links and folder (/tree/...) links are supported.");
  }
  const tail = rest.slice(1);
  if (tail.some((s) => s === "." || s === ".." || s.includes("\\"))) throw invalid(url, "The folder path is not valid.");
  return { owner, repo, tail };
}

/** The longest prefix of `tail` that is one of `refs` is the ref; the remaining segments are the path. */
export function splitRef(tail: string[], refs: string[]): { ref: string; path: string } {
  const known = new Set(refs);
  for (let k = tail.length; k >= 1; k--) {
    const ref = tail.slice(0, k).join("/");
    if (known.has(ref)) return { ref, path: tail.slice(k).join("/") };
  }
  throw new HarnessError({
    code: "VALIDATION",
    error: `No branch or tag matches "${tail.join("/")}"`,
    why: "The part after /tree/ must start with a branch or tag of the repository.",
    fix: "Copy the link from the folder's page on GitHub, or paste the repository link without /tree/.",
  });
}

export function githubRemote(owner: string, repo: string): string {
  return `https://github.com/${owner}/${repo}.git`;
}

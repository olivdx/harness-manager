/** Shorter values are not masked: they would match ordinary text. */
const MIN_CHARS = 8;

interface Match {
  start: number;
  end: number;
  name: string;
  /** Length of the value or line that matched; the longest one names the mask. */
  size: number;
}

/**
 * Replaces the secrets' values in `text` with `***NAME***`: whole values, the lines of a multi-line
 * value (a terminal may indent them or change the line breaks), their JSON-escaped and URL-encoded
 * forms, base64 text that holds one, and what is left of a value cut off at either end of `text`. All matches are found first and overlapping ones become one mask,
 * so no part of a value stays behind when values contain or overlap each other.
 */
export function maskSecrets(text: string, secrets: Array<{ name: string; value: string }>): string {
  const wanted = secrets.map(({ name, value }) => ({ name, parts: parts(value) }));
  const matches = wanted.flatMap(({ name, parts }) => parts.flatMap(encoded).flatMap((part) => find(text, part, name)));
  matches.push(...findBase64(text, wanted));
  if (matches.length === 0) return text;
  matches.sort((a, b) => a.start - b.start);

  const masks: Match[] = [];
  for (const m of matches) {
    const last = masks.at(-1);
    if (!last || m.start >= last.end) {
      masks.push({ ...m });
      continue;
    }
    last.end = Math.max(last.end, m.end);
    if (m.size > last.size) {
      last.size = m.size;
      last.name = m.name;
    }
  }

  let out = "";
  let at = 0;
  for (const m of masks) {
    out += `${text.slice(at, m.start)}***${m.name}***`;
    at = m.end;
  }
  return out + text.slice(at);
}

/** What to look for: the value and each of its lines, without the whitespace around them. */
function parts(value: string): string[] {
  const all = [value, ...value.split(/\r\n|\r|\n/)].map((p) => p.trim());
  return [...new Set(all)].filter((p) => p.length >= MIN_CHARS);
}

/** `part` as it is, inside a JSON string, and in a URL. */
function encoded(part: string): string[] {
  return [...new Set([part, JSON.stringify(part).slice(1, -1), encodeURIComponent(part)])];
}

/** Base64 text that decodes to something with a value in it, such as Basic auth's `user:token`. */
function findBase64(text: string, wanted: Array<{ name: string; parts: string[] }>): Match[] {
  const found: Match[] = [];
  if (wanted.every((w) => w.parts.length === 0)) return found;
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{11,}={0,2}/g)) {
    const decoded = Buffer.from(m[0], "base64").toString("utf8");
    const hit = wanted.find((w) => w.parts.some((p) => decoded.includes(p)));
    if (hit) found.push({ start: m.index, end: m.index + m[0].length, name: hit.name, size: m[0].length });
  }
  return found;
}

/** The name of a secret whose whole value is in one of `input`'s strings or keys, else null. */
export function findSecret(input: unknown, secrets: Array<{ name: string; value: string }>): string | null {
  const json = JSON.stringify(input) ?? "";
  const hit = secrets.find(({ value }) => {
    const v = value.trim();
    return v.length >= MIN_CHARS && json.includes(JSON.stringify(v).slice(1, -1));
  });
  return hit?.name ?? null;
}

function find(text: string, part: string, name: string): Match[] {
  const size = part.length;
  const found: Match[] = [];
  // Step by one: a value can overlap itself.
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + 1)) {
    found.push({ start: i, end: i + size, name, size });
  }
  for (let n = Math.min(size - 1, text.length); n >= MIN_CHARS; n--) {
    if (text.startsWith(part.slice(-n))) {
      found.push({ start: 0, end: n, name, size });
      break;
    }
  }
  for (let n = Math.min(size - 1, text.length); n >= MIN_CHARS; n--) {
    if (text.endsWith(part.slice(0, n))) {
      found.push({ start: text.length - n, end: text.length, name, size });
      break;
    }
  }
  return found;
}

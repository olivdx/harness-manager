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
 * value (a terminal may indent them or change the line breaks), and the rest of a value that the
 * start of `text` was cut out of. All matches are found first and overlapping ones become one mask,
 * so no part of a value stays behind when values contain or overlap each other.
 */
export function maskSecrets(text: string, secrets: Array<{ name: string; value: string }>): string {
  const matches = secrets.flatMap(({ name, value }) => parts(value).flatMap((part) => find(text, part, name)));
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
  return found;
}

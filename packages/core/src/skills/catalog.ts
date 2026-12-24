/** Characters of JSON that listed skills may take, so the context fits a client's tool result limit. */
export const SKILL_LIST_BUDGET = 30_000;
const DEFAULT_SEARCH_LIMIT = 10;

export interface SkillListing {
  name: string;
  description: string;
}

/** A skill source too large to list; `count` is how many of its skills are installed. */
export interface SkillSourceListing {
  source: string;
  count: number;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: SkillListing, b: SkillListing) => compare(a.name, b.name);
const sourceOf = (name: string) => name.split(":", 1)[0]!;

/**
 * Lists whole sources, smallest first, while they fit the budget; the others are only counted.
 * Skills named in `always` are listed whatever their source.
 */
export function budgetSkills(
  all: SkillListing[],
  always: string[] = [],
  budget = SKILL_LIST_BUDGET,
): { skills: SkillListing[]; skillSources: SkillSourceListing[] } {
  const bySource = new Map<string, SkillListing[]>();
  for (const s of all) {
    const source = sourceOf(s.name);
    bySource.set(source, [...(bySource.get(source) ?? []), s]);
  }
  const sources = [...bySource]
    .map(([source, skills]) => ({ source, skills, size: JSON.stringify(skills).length }))
    .sort((a, b) => a.size - b.size || compare(a.source, b.source));

  const required = new Set(always);
  const skills: SkillListing[] = [];
  const skillSources: SkillSourceListing[] = [];
  let used = 0;
  for (const s of sources) {
    used += s.size;
    if (used <= budget) {
      skills.push(...s.skills);
    } else {
      skills.push(...s.skills.filter((k) => required.has(k.name)));
      skillSources.push({ source: s.source, count: s.skills.length });
    }
  }
  return { skills: skills.sort(byName), skillSources: skillSources.sort((a, b) => compare(a.source, b.source)) };
}

/** Keyword search over names and descriptions; a word found in the name counts double. */
export function searchSkills(
  all: SkillListing[],
  q: { query: string; source?: string; limit?: number },
): { skills: SkillListing[]; total: number } {
  const terms = q.query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const matches = all
    .filter((s) => q.source === undefined || sourceOf(s.name) === q.source)
    .map((skill) => {
      const name = skill.name.toLowerCase();
      const description = skill.description.toLowerCase();
      const score = terms.reduce((n, t) => n + (name.includes(t) ? 2 : description.includes(t) ? 1 : 0), 0);
      return { skill, score };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || byName(a.skill, b.skill));
  return { skills: matches.slice(0, q.limit ?? DEFAULT_SEARCH_LIMIT).map((m) => m.skill), total: matches.length };
}

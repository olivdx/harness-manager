/** A file over this size makes its skill too large to install. */
export const SKILL_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** A skill whose files add up to more than this is too large to install. */
export const SKILL_TOTAL_MAX_BYTES = 25 * 1024 * 1024;

export const SOURCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface SkillLimits {
  fileMax: number;
  totalMax: number;
}

export const DEFAULT_SKILL_LIMITS: SkillLimits = { fileMax: SKILL_FILE_MAX_BYTES, totalMax: SKILL_TOTAL_MAX_BYTES };

/** One folder of one GitHub repo at one ref. `path` is POSIX without leading or trailing "/"; "" is the repo root. */
export interface SkillSourceSpec {
  owner: string;
  repo: string;
  ref: string;
  path: string;
}

/** A file of a skill: POSIX path relative to the skill folder. */
export interface CatalogFile {
  path: string;
  size: number;
}

/** One skill found in a source at one commit. */
export interface CatalogEntry {
  /** Folder relative to the source path; "" when the source path itself is the skill. */
  dir: string;
  name: string;
  description: string;
  /** The SKILL.md text. */
  body: string;
  files: CatalogFile[];
  totalSize: number;
  /** Git tree SHA of the skill folder: its content identity. */
  treeSha: string;
  tooLarge: boolean;
}

export interface CatalogWarning {
  dir: string;
  reason: string;
}

export interface SkillFileData {
  path: string;
  content: Buffer;
}

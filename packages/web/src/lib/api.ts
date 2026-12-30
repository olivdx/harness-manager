// Typed client for the Harness API (packages/api), which serves core's read model
// (packages/core/src/services/read.ts). Types mirror it with dates as ISO strings.
//
// Rule for pages and layouts: anything that calls these fetchers must be rendered per request,
// so declare `export const dynamic = "force-dynamic"` in that page or layout.

/** Read per call (never inlined at build time) so the container's runtime HARNESS_API_BASE applies. */
export function apiBase(): string {
  return process.env.HARNESS_API_BASE ?? "http://127.0.0.1:4000";
}

/** ISO-8601 timestamp, as the API serialises a Date. */
export type IsoDate = string;

export type RepoStatus = "initializing" | "ready";
export type FeatureState = "not_started" | "active" | "blocked" | "passing" | "merged";
export type SessionStatus = "open" | "clean" | "unclean" | "abandoned";
export type RunKind = "feature" | "check" | "setup";
export type RunStatus = "queued" | "running" | "passed" | "failed" | "timed_out" | "error";
export type EventKind = "tool_call" | "state_change" | "run";
export type DocKind = "spec" | "plan" | "topic" | "note";
/** An open session's status; a claim with no open session is `paused` (handed off with a note) or `orphaned`. */
export type LiveStatus = "working" | "running_check" | "quiet" | "paused" | "orphaned";

export interface CheckCommand {
  name: string;
  command: string;
  timeoutSec: number;
  exclusive: boolean;
}

export interface RepoSummary {
  id: string;
  name: string;
  description: string | null;
  status: RepoStatus;
  /** The repo's main checkout on each machine that has one. */
  checkouts: Array<{ machineName: string; localPath: string }>;
  tasksDone: number;
  tasksTotal: number;
  agentsLive: number;
  runsActive: number;
  readyToMerge: number;
  uncleanSessions: number;
  lastActivityAt: IsoDate | null;
}

export interface RepoDetail extends RepoSummary {
  rootCommit: string;
  remoteUrl: string | null;
  mainBranch: string | null;
  setupCommand: string | null;
  shell: string | null;
  hardConstraints: string[];
  checkCommands: CheckCommand[];
  queue: Record<FeatureState, number>;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** What an AI client calls itself. Only a label the client chose: show it as text, never as an identity. */
export interface ClientInfo {
  name: string;
  version: string;
}

/** What an active task's worktree adds to main, read from git by the server. */
export interface TaskProgress {
  commits: number;
  files: number;
  changedAt: IsoDate | null;
}

export interface LiveAgent {
  sessionId: string | null;
  repoId: string;
  repoName: string;
  worktreePath: string;
  machineName: string | null;
  /** The clients connected to its session, each once; [] on a `paused` or `orphaned` row. */
  clients: ClientInfo[];
  branch: string | null;
  status: LiveStatus;
  claim: { key: string; behavior: string; state: FeatureState } | null;
  /** The claim's handoff note; set only on a `paused` row. */
  pauseNote: string | null;
  /** null without an `active` claim and when it could not be read. */
  progress: TaskProgress | null;
  lastEvent: { name: string; at: IsoDate; ok: boolean } | null;
  startedAt: IsoDate | null;
}

export interface LiveRun {
  id: string;
  repoId: string;
  worktreePath: string;
  machineName: string | null;
  kind: RunKind;
  command: string;
  status: "queued" | "running";
  elapsedMs: number;
  featureKey: string | null;
}

export interface LiveData {
  agents: LiveAgent[];
  runs: LiveRun[];
  /** Tasks ready to merge (`passing`): the total, and per repo id (repos with none are left out). */
  readyToMerge: { total: number; byRepo: Record<string, number> };
}

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

export interface FeatureRow {
  id: string;
  key: string;
  behavior: string;
  /** Markdown: the task's section of the plan. */
  description: string | null;
  verification: string;
  state: FeatureState;
  dependsOn: string[];
  /** Skills the agent must load before the task can be verified. */
  requiredSkills: string[];
  claimWorktree: string | null;
  machineName: string | null;
  claimBranch: string | null;
  pauseNote: string | null;
  blockedReason: string | null;
  /** null unless the task is `active`, and when it could not be read. */
  progress: TaskProgress | null;
  stale: boolean;
  regressed: boolean;
  verificationEdited: boolean;
  mergedAt: IsoDate | null;
  lastRun: { id: string; status: RunStatus; durationMs: number | null; finishedAt: IsoDate | null } | null;
  passedRun: { id: string; commitSha: string; branch: string; diffStat: DiffStat | null } | null;
}

export interface RunStatDay {
  /** UTC day, YYYY-MM-DD. */
  date: string;
  passed: number;
  failed: number;
}

export interface RepoNotes {
  knownIssues: string[];
  nextSteps: string[];
  updatedAt: IsoDate | null;
}

// The rows below are Prisma models sent as-is. JSON columns are typed `unknown`: the API
// passes them through unvalidated, so narrow them before use.

/** A JSON column that core writes as a string[] (agent tools, doc feature keys); anything else → []. */
export function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export interface Decision {
  id: string;
  repoId: string;
  key: string;
  date: string;
  title: string;
  rationale: string;
  rejected: string | null;
  constraints: string | null;
  createdAt: IsoDate;
}

export interface Agent {
  id: string;
  repoId: string;
  key: string;
  role: string;
  model: string | null;
  /** JSON; core writes a string[]. */
  tools: unknown;
  instructions: string;
}

export interface DocListItem {
  id: string;
  repoId: string;
  kind: DocKind;
  slug: string;
  title: string;
  trigger: string | null;
  /** JSON; core writes a string[] of feature keys. */
  featureKeys: unknown;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface Doc extends DocListItem {
  /** Markdown. */
  body: string;
}

export interface Session {
  id: string;
  repoId: string;
  worktreePath: string;
  machineName: string | null;
  status: SessionStatus;
  branch: string;
  startCommit: string;
  endCommit: string | null;
  pid: number;
  lastSeenAt: IsoDate;
  startedAt: IsoDate;
  endedAt: IsoDate | null;
  summary: string | null;
  /** JSON; core writes { completed, nextSteps, knownIssues, testStatus }. */
  notes: unknown;
  /** JSON; core writes { issues: Array<{ check, error, why, fix }>, runIds }. */
  handoffReport: unknown;
  forceReason: string | null;
}

export interface SessionEvent {
  id: string;
  sessionId: string;
  at: IsoDate;
  kind: EventKind;
  name: string;
  input: unknown;
  output: unknown;
  ok: boolean;
  durationMs: number | null;
}

export interface SessionDetail extends Session {
  events: SessionEvent[];
}

export interface RunDetail {
  id: string;
  repoId: string;
  sessionId: string | null;
  featureId: string | null;
  featureKey: string | null;
  kind: RunKind;
  status: RunStatus;
  command: string;
  cwd: string;
  machineName: string | null;
  shell: string | null;
  exclusive: boolean;
  pid: number | null;
  exitCode: number | null;
  durationMs: number | null;
  stdoutTail: string;
  stderrTail: string;
  branch: string;
  commitSha: string;
  dirty: boolean;
  /** The branch or commit changed while it was queued or running: the result does not count. */
  headMoved: boolean;
  mergeBase: string | null;
  /** JSON; core writes a DiffStat. */
  diffStat: unknown;
  queuedAt: IsoDate;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
}

export interface TimelineEntry {
  at: IsoDate;
  kind: "state_change" | "run";
  label: string;
  runId?: string;
}

/** How long one API call may take, body included, before it counts as unreachable. */
export const API_TIMEOUT_MS = 10_000;

/** The API could not be reached at all (refused, DNS, reset, no answer within API_TIMEOUT_MS…). */
export class ApiUnreachableError extends Error {
  readonly url: string;
  constructor(url: string, options?: { cause?: unknown }) {
    super(`API unreachable at ${url}`, options);
    this.name = "ApiUnreachableError";
    this.url = url;
  }
}

/** How long one API write may take: a skill install can clone a GitHub repo and store every file of a source. */
export const API_WRITE_TIMEOUT_MS = 150_000;

/** An API write that got no answer within API_WRITE_TIMEOUT_MS: the server may still be working on it. */
export class ApiWriteTimeoutError extends ApiUnreachableError {
  constructor(url: string, options?: { cause?: unknown }) {
    super(url, options);
    this.name = "ApiWriteTimeoutError";
    this.message =
      `No answer from ${url} within ${API_WRITE_TIMEOUT_MS / 1000} s: the server may be still finishing. ` +
      "Reload the page in a moment to see the result.";
  }
}

/** The API answered with a non-2xx status; `message` is the body's `error` when present. */
export class ApiError extends Error {
  readonly status: number;
  readonly url: string;
  constructor(status: number, url: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.url = url;
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    if (typeof error === "string" && error.length > 0) return error;
  } catch {
    // not JSON; fall through
  }
  return `HTTP ${res.status}`;
}

export async function get<T>(path: string): Promise<T> {
  const url = `${apiBase()}${path}`;
  // A hung API must not hang the page: after the timeout the page shows the inline ApiNotice.
  const signal = AbortSignal.timeout(API_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal });
  } catch (cause) {
    throw new ApiUnreachableError(url, { cause });
  }
  if (!res.ok) throw new ApiError(res.status, url, await errorMessage(res));
  try {
    return (await res.json()) as T;
  } catch (cause) {
    // The timeout also covers the body: a stalled body is "unreachable", not a crash.
    if (signal.aborted) throw new ApiUnreachableError(url, { cause });
    throw cause;
  }
}

async function errorParts(res: Response): Promise<{ error: string; fix?: string }> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null) {
      const error = (body as { error?: unknown }).error;
      const fix = (body as { fix?: unknown }).fix;
      if (typeof error === "string" && error.length > 0) {
        return typeof fix === "string" && fix.length > 0 ? { error, fix } : { error };
      }
    }
  } catch {
    // not JSON; fall through
  }
  return { error: `HTTP ${res.status}` };
}

/**
 * POST or DELETE against the API. A skill write may clone a repo first, so it waits API_WRITE_TIMEOUT_MS and a
 * timeout is ApiWriteTimeoutError. Otherwise the same error classes as `get`. A 204 response yields null.
 */
export async function send<T>(method: "POST" | "DELETE", path: string, body?: unknown): Promise<T | null> {
  const url = `${apiBase()}${path}`;
  const signal = AbortSignal.timeout(API_WRITE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      signal,
      headers: method === "POST" ? { "content-type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch (cause) {
    throw signal.aborted ? new ApiWriteTimeoutError(url, { cause }) : new ApiUnreachableError(url, { cause });
  }
  if (!res.ok) {
    const parts = await errorParts(res);
    const message = parts.fix ? `${parts.error.replace(/\.$/, "")}. ${parts.fix}` : parts.error;
    throw new ApiError(res.status, url, message);
  }
  if (res.status === 204) return null;
  try {
    return (await res.json()) as T;
  } catch (cause) {
    if (signal.aborted) throw new ApiWriteTimeoutError(url, { cause });
    throw cause;
  }
}

/** Like `get`, but a 404 means "no such item" and yields null. */
async function getOrNull<T>(path: string): Promise<T | null> {
  try {
    return await get<T>(path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

const seg = encodeURIComponent;

export const listRepos = () => get<RepoSummary[]>("/repos");
export const repo = (id: string) => getOrNull<RepoDetail>(`/repos/${seg(id)}`);
export const live = (repoId?: string) => get<LiveData>(repoId ? `/repos/${seg(repoId)}/live` : "/live");
export const features = (id: string) => get<FeatureRow[]>(`/repos/${seg(id)}/features`);
export const runStats = (id: string, days: 14 | 30) => get<RunStatDay[]>(`/repos/${seg(id)}/stats/runs?days=${days}`);
export const notes = (id: string) => get<RepoNotes>(`/repos/${seg(id)}/notes`);
export const decisions = (id: string) => get<Decision[]>(`/repos/${seg(id)}/decisions`);
export const agents = (id: string) => get<Agent[]>(`/repos/${seg(id)}/agents`);
export const docs = (id: string) => get<DocListItem[]>(`/repos/${seg(id)}/docs`);
export const doc = (id: string, slug: string) => getOrNull<Doc>(`/repos/${seg(id)}/docs/${seg(slug)}`);
export const sessions = (id: string) => get<Session[]>(`/repos/${seg(id)}/sessions`);
export const session = (id: string) => getOrNull<SessionDetail>(`/sessions/${seg(id)}`);
export const run = (id: string) => getOrNull<RunDetail>(`/runs/${seg(id)}`);
export const featureTimeline = (featureId: string) => get<TimelineEntry[]>(`/features/${seg(featureId)}/timeline`);

export interface CatalogFile {
  path: string;
  size: number;
}

export interface CatalogWarning {
  dir: string;
  reason: string;
}

export interface InstalledState {
  key: string;
  treeSha: string;
  updateAvailable: boolean;
}

export interface SkillEntrySummary {
  dir: string;
  name: string;
  description: string;
  files: CatalogFile[];
  totalSize: number;
  treeSha: string;
  tooLarge: boolean;
  installed: InstalledState | null;
  goneUpstream?: boolean;
}

/** Catalog entry with SKILL.md body, as GET /skills/sources/:id/entry returns it. */
export interface SkillEntry extends SkillEntrySummary {
  body: string;
}

/** SourceView with dates as ISO strings. */
export interface SkillSource {
  id: string;
  name: string;
  url: string;
  owner: string;
  repo: string;
  ref: string;
  path: string;
  catalogCommit: string | null;
  fetchedAt: IsoDate | null;
  warnings: CatalogWarning[];
  entries: SkillEntrySummary[];
}

export interface InstalledSkillSummary {
  key: string;
  name: string;
  description: string;
  sourceId: string;
  sourceName: string;
  commitSha: string;
  treeSha: string;
  installedAt: IsoDate;
  updatedAt: IsoDate;
  updateAvailable: boolean;
  goneUpstream: boolean;
}

export const skillSources = () => get<SkillSource[]>("/skills/sources");
export const skillEntry = (sourceId: string, dir: string) =>
  get<SkillEntry>(`/skills/sources/${seg(sourceId)}/entry?dir=${seg(dir)}`);
export const installedSkills = () => get<InstalledSkillSummary[]>("/skills");

/** A secret as GET /secrets returns it. No API route returns its value. */
export interface SecretView {
  name: string;
  description: string;
  /** False when this machine no longer has the key it was saved with: enter the value again. */
  readable: boolean;
  lastUsedAt: IsoDate | null;
  /** Repo name, or the folder of an unregistered repo. */
  lastUsedIn: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export const secrets = () => get<SecretView[]>("/secrets");

/** One open connection of a client. */
export interface MachineConnection {
  id: string;
  /** null when the client sent no name. */
  client: ClientInfo | null;
  connectedAt: IsoDate;
  lastSeenAt: IsoDate;
  /** The open sessions it works in; empty before it opened a repo. */
  worktrees: Array<{ repoName: string; worktreePath: string }>;
}

/** A machine as GET /machines returns it: never its key. */
export interface MachineView {
  id: string;
  name: string;
  hasKey: boolean;
  createdAt: IsoDate;
  lastSeenAt: IsoDate | null;
  revokedAt: IsoDate | null;
  connected: boolean;
  /** Oldest first. */
  connections: MachineConnection[];
  /** Tasks claimed from this machine and not merged yet. */
  holding: Array<{ repo: string; key: string; state: FeatureState }>;
}

/** The only answer that carries a key: the one to the request that issued it. */
export interface IssuedMachineKey {
  machine: MachineView;
  key: string;
}

export const machines = () => get<MachineView[]>("/machines");

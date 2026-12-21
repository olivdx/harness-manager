export * from "./schemas/index.js";
export * from "./errors.js";
export * from "./db/client.js";
export { createHarness, defaultMaxParallelRuns, type Harness, type HarnessDeps } from "./harness.js";
export { ContextService, type ContextResult, type ManagedContext } from "./services/context.js";
export { RepoService } from "./services/repos.js";
export { SessionService, type CloseData } from "./services/sessions.js";
export { KnowledgeService, type DocSummary } from "./services/knowledge.js";
export { RunService, type RunView, type StartRunRequest } from "./services/runs.js";
export { FeatureService, type FeatureView } from "./services/features.js";
export { ChecksService, type Issue, type IssueCheck } from "./services/checks.js";
export { OPERATING_RULES } from "./domain/operating-rules.js";
export { HARNESS_TOOL_NAMES, type HarnessToolName } from "./domain/tool-names.js";
export { DEFAULT_AGENTS } from "./domain/default-agents.js";
export { DEFAULT_DEBUG_PATTERNS, DEFAULT_TRACE_FILE_GLOBS, DEFAULT_TRACE_COMMIT_PATTERNS } from "./domain/scan.js";
export { normalizePath, inspectWorktree, type WorktreeInfo } from "./git/inspect.js";
export type {
  Repo,
  Feature,
  Session,
  VerificationRun,
  FeatureState,
  RepoStatus,
  DocKind,
  RunStatus,
  RunKind,
  PrismaClient,
} from "./generated/prisma/client.js";

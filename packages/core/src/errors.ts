export type ErrorCode =
  | "NOT_A_GIT_REPO"
  | "NO_COMMITS"
  | "REPO_NOT_REGISTERED"
  | "ALREADY_REGISTERED"
  | "NO_OPEN_SESSION"
  | "WIP_LIMIT"
  | "NOT_READY"
  | "ON_MAIN_BRANCH"
  | "DETACHED_HEAD"
  | "BRANCH_HAS_UNMERGED_TASK"
  | "TASK_NOT_CLAIMABLE"
  | "TASK_TAKEN"
  | "DEPENDENCIES_NOT_MERGED"
  | "VERIFICATION_LOCKED"
  | "TRIVIAL_VERIFICATION"
  | "SKILLS_NOT_LOADED"
  | "INVALID_STATE"
  | "NOT_FOUND"
  | "DB_UNAVAILABLE"
  | "VALIDATION"
  | "SOURCE_UNAVAILABLE"
  | "MACHINE_REVOKED"
  | "MACHINE_DISCONNECTED";

export interface HarnessErrorInit {
  code: ErrorCode;
  error: string;
  why: string;
  fix: string;
}

function render(i: { error: string; why: string; fix: string }): string {
  return `ERROR: ${i.error}\nWHY: ${i.why}\nFIX: ${i.fix}`;
}

export class HarnessError extends Error {
  readonly code: ErrorCode;
  readonly error: string;
  readonly why: string;
  readonly fix: string;

  constructor(init: HarnessErrorInit) {
    super(render(init));
    this.name = "HarnessError";
    this.code = init.code;
    this.error = init.error;
    this.why = init.why;
    this.fix = init.fix;
  }

  toAgentText(): string {
    return render(this);
  }
}

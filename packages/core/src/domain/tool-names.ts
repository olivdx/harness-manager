/** Every MCP tool the harness exposes. Error FIX texts, rules and agent instructions may only name these. */
export const HARNESS_TOOL_NAMES = [
  "harness_init",
  "harness_relink",
  "harness_update_config",
  "harness_get_context",
  "harness_list_features",
  "harness_upsert_feature",
  "harness_claim_task",
  "harness_release_task",
  "harness_reopen_feature",
  "harness_mark_merged",
  "harness_verify_feature",
  "harness_run_checks",
  "harness_get_run",
  "harness_check_readiness",
  "harness_update_notes",
  "harness_add_decision",
  "harness_list_decisions",
  "harness_upsert_agent",
  "harness_save_doc",
  "harness_get_doc",
  "harness_list_docs",
  "harness_handoff",
  "harness_get_skill",
  "harness_get_skill_file",
] as const;

export type HarnessToolName = (typeof HARNESS_TOOL_NAMES)[number];

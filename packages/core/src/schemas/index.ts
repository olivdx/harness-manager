import { z } from "zod";

export const CheckCommandSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  timeoutSec: z.number().int().positive().optional(),
  exclusive: z.boolean().default(false),
});
export type CheckCommand = z.infer<typeof CheckCommandSchema>;

export const RepoConfigInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  hardConstraints: z.array(z.string()).default([]),
  setupCommand: z.string().optional(),
  checkCommands: z.array(CheckCommandSchema).default([]),
  mainBranch: z.string().optional(),
  shell: z.string().optional(),
});
export type RepoConfigInput = z.infer<typeof RepoConfigInputSchema>;

// partial() wraps each field in optional, so defaults are not applied to absent fields.
export const RepoConfigPatchSchema = RepoConfigInputSchema.partial();
export type RepoConfigPatch = z.infer<typeof RepoConfigPatchSchema>;

export const FeatureKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
export type FeatureKey = z.infer<typeof FeatureKeySchema>;

// Upsert schemas leave dependsOn/exclusive/tools/featureKeys optional without defaults: services apply
// [] / false on create and keep the stored value on edit.
/** Plain object (has `.shape`) for tool registration; use FeatureInputSchema for validation. */
export const FeatureInputObject = z.object({
  key: FeatureKeySchema,
  behavior: z.string().min(1),
  verification: z.string().min(1),
  dependsOn: z.array(FeatureKeySchema).optional(),
  timeoutSec: z.number().int().positive().optional(),
  exclusive: z.boolean().optional(),
  state: z.enum(["not_started", "blocked"]).default("not_started"),
  blockedReason: z.string().optional(),
});
export const FeatureInputSchema = FeatureInputObject.refine((f) => f.state !== "blocked" || !!f.blockedReason, {
    message: "blockedReason is required when state is blocked",
    path: ["blockedReason"],
  });
export type FeatureInput = z.infer<typeof FeatureInputSchema>;

export const DecisionInputSchema = z.object({
  key: z.string().min(1),
  date: z.string().min(1),
  title: z.string().min(1),
  rationale: z.string().min(1),
  rejected: z.string().optional(),
  constraints: z.string().optional(),
});
export type DecisionInput = z.infer<typeof DecisionInputSchema>;

export const AgentInputSchema = z.object({
  key: z.string().min(1),
  role: z.string().min(1),
  model: z.string().optional(),
  tools: z.array(z.string()).optional(),
  instructions: z.string().min(1),
});
export type AgentInput = z.infer<typeof AgentInputSchema>;

export const DocInputSchema = z.object({
  kind: z.enum(["spec", "plan", "topic", "note"]),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  title: z.string().min(1),
  body: z.string(),
  trigger: z.string().optional(),
  featureKeys: z.array(FeatureKeySchema).optional(),
});
export type DocInput = z.infer<typeof DocInputSchema>;

export const NotesPatchSchema = z.object({
  addKnownIssues: z.array(z.string()).optional(),
  removeKnownIssues: z.array(z.string()).optional(),
  addNextSteps: z.array(z.string()).optional(),
  removeNextSteps: z.array(z.string()).optional(),
});
export type NotesPatch = z.infer<typeof NotesPatchSchema>;

/** Plain object (has `.shape`) for tool registration; use HandoffInputSchema for validation. */
export const HandoffInputObject = z.object({
  summary: z.string().min(1),
  completed: z.array(z.string()).default([]),
  nextSteps: z.array(z.string()).default([]),
  knownIssues: z.array(z.string()).default([]),
  testStatus: z.string().optional(),
  pauseNote: z.string().optional(),
  force: z.boolean().default(false),
  reason: z.string().optional(),
});
export const HandoffInputSchema = HandoffInputObject.refine((h) => !h.force || !!h.reason, {
    message: "reason is required when force is true",
    path: ["reason"],
  });
export type HandoffInput = z.infer<typeof HandoffInputSchema>;

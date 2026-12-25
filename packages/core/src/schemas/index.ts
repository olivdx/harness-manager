import { z } from "zod";
import { HarnessError } from "../errors.js";

/** One day. Node timers above 2^31-1 ms fire after 1 ms, so an unbounded timeout would end a run at once. */
export const MAX_TIMEOUT_SEC = 86400;
const TimeoutSecSchema = z.number().int().positive().max(MAX_TIMEOUT_SEC);

export const CheckCommandSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  timeoutSec: TimeoutSecSchema.optional(),
  exclusive: z.boolean().default(false),
});
export type CheckCommand = z.infer<typeof CheckCommandSchema>;

const notEmpty = (field: string) =>
  `${field} must not be empty: a guard cannot be disabled (omit the field to keep the defaults)`;

/** A regex source that must compile with `flags`; the issue names the pattern. */
function regexSource(what: string, flags: string) {
  return z
    .string()
    .min(1, `${what} must be a non-empty string`)
    .superRefine((p, ctx) => {
      try {
        new RegExp(p, flags);
      } catch (e) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${what} ${JSON.stringify(p)} is not a valid regular expression: ${(e as Error).message}`,
        });
      }
    });
}

const nonBlank = (what: string) => z.string().refine((s) => s.trim().length > 0, `${what} must be a non-empty string`);
const trimmed = (what: string) => nonBlank(what).transform((s) => s.trim());
/** ".PY " becomes "py": the scan compares bare lower-case extensions. */
const extension = z
  .string()
  .transform((s) => s.trim().replace(/^\.+/, "").trim().toLowerCase())
  .refine((s) => s.length > 0, "debug pattern extension must be a non-empty string");

/** Replaces the default debug/leftover patterns (domain/scan.ts) for the handoff `debug` check. */
export const DebugPatternSchema = z.object({
  pattern: regexSource("debug pattern", ""),
  extensions: z.array(extension).min(1, notEmpty("extensions")).optional(),
});

/** Each present key replaces that default list (spec §12.4). */
export const TraceGuardSchema = z.object({
  files: z.array(trimmed("trace guard file glob")).min(1, notEmpty("traceGuard.files")).optional(),
  commits: z.array(regexSource("trace guard commit pattern", "im")).min(1, notEmpty("traceGuard.commits")).optional(),
});
export type TraceGuard = z.infer<typeof TraceGuardSchema>;

export const RepoConfigInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  hardConstraints: z.array(z.string()).default([]),
  setupCommand: z.string().optional(),
  checkCommands: z.array(CheckCommandSchema).default([]),
  mainBranch: z.string().optional(),
  shell: z.string().optional(),
  debugPatterns: z.array(DebugPatternSchema).min(1, notEmpty("debugPatterns")).optional(),
  traceGuard: TraceGuardSchema.optional(),
  requiredSkills: z
    .array(z.string().min(1))
    .default([])
    .describe("Skills (source:name) required by default for new features: agents must load them before verifying."),
});
export type RepoConfigInput = z.input<typeof RepoConfigInputSchema>;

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
  behavior: z.string().min(1).describe("One or two sentences: what works when the task is done."),
  description: z
    .string()
    .optional()
    .describe(
      "Markdown: the task's full section from the plan (files, interfaces, steps), copied rather than summarized. " +
        "Shown on the dashboard and given to the agent that claims the task. Omit on edit to keep it; blank clears it.",
    ),
  verification: z.string().min(1),
  dependsOn: z.array(FeatureKeySchema).optional(),
  requiredSkills: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Skills (source:name) the agent must load before verifying. Omit on create to use the repo's default; [] requires none.",
    ),
  timeoutSec: TimeoutSecSchema.optional(),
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

export const MAX_SECRET_BYTES = 16384;

export const SecretNameSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, "must be 1-64 capital letters, digits or underscores and start with a letter");

/** A pasted one-line token loses the spaces and line break around it; a multi-line value (a key file) is kept as is. */
const SecretValueSchema = z
  .string()
  .transform((v) => (/[\r\n]/.test(v.trim()) ? v : v.trim()))
  .refine((v) => v.length > 0, "must not be empty")
  .refine((v) => Buffer.byteLength(v, "utf8") <= MAX_SECRET_BYTES, `must be at most ${MAX_SECRET_BYTES} bytes`);

const SecretDescriptionSchema = z.string().trim().max(500);

export const SecretInputSchema = z.object({
  name: SecretNameSchema,
  description: SecretDescriptionSchema.default(""),
  value: SecretValueSchema,
});
export type SecretInput = z.input<typeof SecretInputSchema>;

/** The name cannot change: it is part of what the value is encrypted for. */
export const SecretPatchSchema = z.object({
  description: SecretDescriptionSchema.optional(),
  value: SecretValueSchema.optional(),
});
export type SecretPatch = z.input<typeof SecretPatchSchema>;

export const MachineNameSchema = z
  .string()
  .trim()
  .min(1, "must not be empty")
  .max(64, "must be at most 64 characters")
  .regex(/^\P{Cc}*$/u, "must not contain control characters");

/** Parses `value` with `schema`; a mismatch becomes HarnessError(VALIDATION) listing every issue. */
export function parseInput<S extends z.ZodTypeAny>(schema: S, value: unknown, what: string): z.output<S> {
  const r = schema.safeParse(value);
  if (r.success) return r.data as z.output<S>;
  const issues = r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));
  throw new HarnessError({
    code: "VALIDATION",
    error: `Invalid ${what}: ${issues.join("; ")}`,
    why: "The input does not satisfy the expected shape.",
    fix: "Correct the listed fields and retry.",
  });
}

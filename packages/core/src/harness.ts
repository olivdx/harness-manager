import os from "node:os";
import type { PrismaClient } from "./generated/prisma/client.js";
import { defaultMaxParallelRuns, localMachine, type Machine } from "./machine/index.js";
import { ChecksService } from "./services/checks.js";
import { ContextService } from "./services/context.js";
import { FeatureService } from "./services/features.js";
import { KnowledgeService } from "./services/knowledge.js";
import { nameLocalMachine } from "./services/local-machine.js";
import { MachineService, keylessAllowedByEnv } from "./services/machines.js";
import { ProgressService } from "./services/progress.js";
import { ReadService } from "./services/read.js";
import { RepoService } from "./services/repos.js";
import { RunService } from "./services/runs.js";
import { SecretService } from "./services/secrets.js";
import { SessionService } from "./services/sessions.js";
import { SkillService } from "./services/skills.js";
import { SecretCipher, defaultSecretKeyFile } from "./secrets/cipher.js";
import { GitSkillFetcher, type SkillFetcher } from "./skills/fetcher.js";

export interface HarnessDeps {
  prisma: PrismaClient;
  databaseUrl: string;
  pid: number;
  now: () => Date;
}

export interface Harness {
  prisma: PrismaClient;
  /** The machine this process runs on. */
  localMachine: Machine;
  /** Names it after the host unless it already has a name. Call it when a server starts. */
  nameLocalMachine(): Promise<void>;
  repos: RepoService;
  sessions: SessionService;
  knowledge: KnowledgeService;
  runs: RunService;
  features: FeatureService;
  checks: ChecksService;
  context: ContextService;
  read: ReadService;
  /** What the worktrees of active tasks have changed. It reads only between its start() and stop(). */
  progress: ProgressService;
  /** Machine-wide skill sources and installed skills (the Marketplace). */
  skills: SkillService;
  /** Machine-wide encrypted secrets that agents can read. */
  secrets: SecretService;
  /** The machines that may connect, their keys and their live connections. */
  machines: MachineService;
  /**
   * Stops the verification runs this process is executing (kills their commands, marks them error,
   * releases their slots), waiting at most ~5 s. Call it on exit, before abandoning sessions and
   * disconnecting Prisma. A hard crash cannot run it: the commands' processes are then orphaned.
   */
  shutdown(): Promise<void>;
}

export function createHarness(opts: {
  prisma: PrismaClient;
  databaseUrl: string;
  pid?: number;
  maxParallelRuns?: number;
  now?: () => Date;
  /** Reads skill sources; defaults to the git CLI against github.com. */
  skillFetcher?: SkillFetcher;
  /** Where installed skills are mirrored on disk; defaults to HARNESS_SKILLS_DIR or ~/.harness/skills. */
  skillsDir?: string;
  /** The key secrets are encrypted with; defaults to HARNESS_SECRET_KEY_FILE or ~/.harness/secret.key. */
  secretKeyFile?: string;
  /** Clients without a key may connect, as the local machine; defaults to HARNESS_ALLOW_KEYLESS, which only "0" turns off. */
  allowKeyless?: boolean;
}): Harness {
  const deps: HarnessDeps = {
    prisma: opts.prisma,
    databaseUrl: opts.databaseUrl,
    pid: opts.pid ?? process.pid,
    now: opts.now ?? (() => new Date()),
  };
  const machine: { -readonly [K in keyof Machine]: Machine[K] } = localMachine({
    maxParallelRuns: opts.maxParallelRuns ?? defaultMaxParallelRuns(),
    skillsDir: opts.skillsDir,
  });
  const repos = new RepoService(deps);
  const sessions = new SessionService(deps);
  const knowledge = new KnowledgeService(deps);
  const secrets = new SecretService(deps, new SecretCipher(opts.secretKeyFile ?? defaultSecretKeyFile()));
  const runs = new RunService(deps, secrets);
  const features = new FeatureService(deps, runs, repos);
  const checks = new ChecksService(deps, runs, features, repos, sessions);
  const context = new ContextService(deps, repos, sessions, knowledge, runs, features, checks, secrets);
  const machines = new MachineService(deps, opts.allowKeyless ?? keylessAllowedByEnv());
  const progress = new ProgressService(deps, machine, () => machines.connected());
  const read = new ReadService(deps, machines, progress);
  const skills = new SkillService(deps, opts.skillFetcher ?? new GitSkillFetcher(), machine, undefined, () => machines.connected());
  return {
    prisma: opts.prisma,
    localMachine: machine,
    nameLocalMachine: async () => {
      machine.name = await nameLocalMachine(opts.prisma, os.hostname());
    },
    repos,
    sessions,
    knowledge,
    runs,
    features,
    checks,
    context,
    read,
    progress,
    skills,
    secrets,
    machines,
    shutdown: () => runs.shutdown(),
  };
}

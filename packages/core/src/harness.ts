import os from "node:os";
import type { PrismaClient } from "./generated/prisma/client.js";
import { ChecksService } from "./services/checks.js";
import { ContextService } from "./services/context.js";
import { FeatureService } from "./services/features.js";
import { KnowledgeService } from "./services/knowledge.js";
import { ReadService } from "./services/read.js";
import { RepoService } from "./services/repos.js";
import { RunService } from "./services/runs.js";
import { SessionService } from "./services/sessions.js";

export interface HarnessDeps {
  prisma: PrismaClient;
  databaseUrl: string;
  pid: number;
  maxParallelRuns: number;
  now: () => Date;
}

export interface Harness {
  prisma: PrismaClient;
  repos: RepoService;
  sessions: SessionService;
  knowledge: KnowledgeService;
  runs: RunService;
  features: FeatureService;
  checks: ChecksService;
  context: ContextService;
  read: ReadService;
  /**
   * Stops the verification runs this process is executing (kills their commands, marks them error,
   * releases their slots), waiting at most ~5 s. Call it on exit, before abandoning sessions and
   * disconnecting Prisma. A hard crash cannot run it: the commands' processes are then orphaned.
   */
  shutdown(): Promise<void>;
}

/** Default half the CPUs, minimum 1. */
export function defaultMaxParallelRuns(): number {
  return Math.max(1, Math.floor(os.availableParallelism() / 2));
}

export function createHarness(opts: {
  prisma: PrismaClient;
  databaseUrl: string;
  pid?: number;
  maxParallelRuns?: number;
  now?: () => Date;
}): Harness {
  const deps: HarnessDeps = {
    prisma: opts.prisma,
    databaseUrl: opts.databaseUrl,
    pid: opts.pid ?? process.pid,
    maxParallelRuns: opts.maxParallelRuns ?? defaultMaxParallelRuns(),
    now: opts.now ?? (() => new Date()),
  };
  const repos = new RepoService(deps);
  const sessions = new SessionService(deps);
  const knowledge = new KnowledgeService(deps);
  const runs = new RunService(deps);
  const features = new FeatureService(deps, runs, repos);
  const checks = new ChecksService(deps, runs, features, repos, sessions);
  const context = new ContextService(deps, repos, sessions, knowledge, runs, features, checks);
  const read = new ReadService(deps);
  return {
    prisma: opts.prisma,
    repos,
    sessions,
    knowledge,
    runs,
    features,
    checks,
    context,
    read,
    shutdown: () => runs.shutdown(),
  };
}

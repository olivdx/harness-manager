-- CreateEnum
CREATE TYPE "RepoStatus" AS ENUM ('initializing', 'ready');

-- CreateEnum
CREATE TYPE "FeatureState" AS ENUM ('not_started', 'active', 'blocked', 'passing', 'merged');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('open', 'clean', 'unclean', 'abandoned');

-- CreateEnum
CREATE TYPE "DocKind" AS ENUM ('spec', 'plan', 'topic', 'note');

-- CreateEnum
CREATE TYPE "RunKind" AS ENUM ('feature', 'check', 'setup');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('queued', 'running', 'passed', 'failed', 'timed_out', 'error');

-- CreateEnum
CREATE TYPE "EventKind" AS ENUM ('tool_call', 'state_change', 'run');

-- CreateTable
CREATE TABLE "Repo" (
    "id" TEXT NOT NULL,
    "rootCommit" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "localPath" TEXT NOT NULL,
    "remoteUrl" TEXT,
    "mainBranch" TEXT,
    "description" TEXT,
    "status" "RepoStatus" NOT NULL DEFAULT 'initializing',
    "hardConstraints" JSONB NOT NULL DEFAULT '[]',
    "setupCommand" TEXT,
    "checkCommands" JSONB NOT NULL DEFAULT '[]',
    "debugPatterns" JSONB NOT NULL DEFAULT '[]',
    "traceGuard" JSONB NOT NULL DEFAULT '{}',
    "shell" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Repo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Feature" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "behavior" TEXT NOT NULL,
    "verification" TEXT NOT NULL,
    "timeoutSec" INTEGER,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "dependsOn" JSONB NOT NULL DEFAULT '[]',
    "state" "FeatureState" NOT NULL DEFAULT 'not_started',
    "blockedReason" TEXT,
    "claimWorktree" TEXT,
    "claimBranch" TEXT,
    "claimedAt" TIMESTAMP(3),
    "pauseNote" TEXT,
    "passedRunId" TEXT,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "regressed" BOOLEAN NOT NULL DEFAULT false,
    "mergedAt" TIMESTAMP(3),
    "verificationEditedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Feature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "model" TEXT,
    "tools" JSONB NOT NULL DEFAULT '[]',
    "instructions" TEXT NOT NULL,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Decision" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "rejected" TEXT,
    "constraints" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepoNotes" (
    "repoId" TEXT NOT NULL,
    "knownIssues" JSONB NOT NULL DEFAULT '[]',
    "nextSteps" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepoNotes_pkey" PRIMARY KEY ("repoId")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "kind" "DocKind" NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "trigger" TEXT,
    "body" TEXT NOT NULL,
    "featureKeys" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "worktreePath" TEXT NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'open',
    "branch" TEXT NOT NULL,
    "startCommit" TEXT NOT NULL,
    "endCommit" TEXT,
    "pid" INTEGER NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "summary" TEXT,
    "notes" JSONB,
    "handoffReport" JSONB,
    "forceReason" TEXT,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionEvent" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" "EventKind" NOT NULL,
    "name" TEXT NOT NULL,
    "input" JSONB,
    "output" JSONB,
    "ok" BOOLEAN NOT NULL,
    "durationMs" INTEGER,

    CONSTRAINT "SessionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationRun" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "sessionId" TEXT,
    "featureId" TEXT,
    "kind" "RunKind" NOT NULL,
    "status" "RunStatus" NOT NULL,
    "command" TEXT NOT NULL,
    "cwd" TEXT NOT NULL,
    "shell" TEXT,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "pid" INTEGER,
    "exitCode" INTEGER,
    "durationMs" INTEGER,
    "stdoutTail" TEXT NOT NULL DEFAULT '',
    "stderrTail" TEXT NOT NULL DEFAULT '',
    "branch" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "dirty" BOOLEAN NOT NULL,
    "mergeBase" TEXT,
    "diffStat" JSONB,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "VerificationRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Repo_rootCommit_key" ON "Repo"("rootCommit");

-- CreateIndex
CREATE UNIQUE INDEX "Feature_passedRunId_key" ON "Feature"("passedRunId");

-- CreateIndex
CREATE INDEX "Feature_repoId_state_idx" ON "Feature"("repoId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "Feature_repoId_key_key" ON "Feature"("repoId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_repoId_key_key" ON "Agent"("repoId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Decision_repoId_key_key" ON "Decision"("repoId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Document_repoId_slug_key" ON "Document"("repoId", "slug");

-- CreateIndex
CREATE INDEX "Session_repoId_status_idx" ON "Session"("repoId", "status");

-- CreateIndex
CREATE INDEX "SessionEvent_sessionId_at_idx" ON "SessionEvent"("sessionId", "at");

-- AddForeignKey
ALTER TABLE "Feature" ADD CONSTRAINT "Feature_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feature" ADD CONSTRAINT "Feature_passedRunId_fkey" FOREIGN KEY ("passedRunId") REFERENCES "VerificationRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Decision" ADD CONSTRAINT "Decision_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepoNotes" ADD CONSTRAINT "RepoNotes_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionEvent" ADD CONSTRAINT "SessionEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationRun" ADD CONSTRAINT "VerificationRun_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationRun" ADD CONSTRAINT "VerificationRun_featureId_fkey" FOREIGN KEY ("featureId") REFERENCES "Feature"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- At most one open session per worktree (spec §6.1, §8)
CREATE UNIQUE INDEX "Session_open_worktree_key" ON "Session"("worktreePath") WHERE "status" = 'open';
-- WIP=1 per worktree: one active/blocked claim per worktree (spec §9 R1)
CREATE UNIQUE INDEX "Feature_claim_wip_key" ON "Feature"("claimWorktree") WHERE "state" IN ('active', 'blocked');

-- Sessions, claims, runs and local paths belong to a machine. Everything that exists goes to the machine
-- 'local', the one this database was used from so far. No row is deleted.
-- Prisma runs the statements one by one, so the transaction is explicit: a failure leaves the database as it was.
BEGIN;

CREATE TABLE "Machine" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "keyIssuedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "Machine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Machine_name_key" ON "Machine"("name");
CREATE UNIQUE INDEX "Machine_keyHash_key" ON "Machine"("keyHash");

INSERT INTO "Machine" ("id", "name") VALUES ('local', 'This machine');

ALTER TABLE "Session" ADD COLUMN "machineId" TEXT;
ALTER TABLE "VerificationRun" ADD COLUMN "machineId" TEXT;
ALTER TABLE "Feature" ADD COLUMN "claimMachineId" TEXT;

UPDATE "Session" SET "machineId" = 'local';
UPDATE "VerificationRun" SET "machineId" = 'local';
UPDATE "Feature" SET "claimMachineId" = 'local' WHERE "claimWorktree" IS NOT NULL;

ALTER TABLE "Session" ALTER COLUMN "machineId" SET NOT NULL;
ALTER TABLE "VerificationRun" ALTER COLUMN "machineId" SET NOT NULL;

ALTER TABLE "Session" ADD CONSTRAINT "Session_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VerificationRun" ADD CONSTRAINT "VerificationRun_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Feature" ADD CONSTRAINT "Feature_claimMachineId_fkey" FOREIGN KEY ("claimMachineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "RepoCheckout" (
    "repoId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "localPath" TEXT NOT NULL,

    CONSTRAINT "RepoCheckout_pkey" PRIMARY KEY ("repoId", "machineId")
);

ALTER TABLE "RepoCheckout" ADD CONSTRAINT "RepoCheckout_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RepoCheckout" ADD CONSTRAINT "RepoCheckout_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "RepoCheckout" ("repoId", "machineId", "localPath")
SELECT "id", 'local', "localPath" FROM "Repo" WHERE "localPath" IS NOT NULL;

-- A repo without a hosted remote is identified by its machine and folder: path:<machine id>:<path>
UPDATE "Repo" SET "projectKey" = 'path:local:' || substr("projectKey", length('path:') + 1)
WHERE left("projectKey", length('path:')) = 'path:';

-- A worktree is the pair (machine, path).
DROP INDEX "Session_open_worktree_key";
CREATE UNIQUE INDEX "Session_open_worktree_key" ON "Session"("machineId", "worktreePath") WHERE "status" = 'open';

DROP INDEX "Feature_claim_wip_key";
CREATE UNIQUE INDEX "Feature_claim_wip_key" ON "Feature"("claimMachineId", "claimWorktree") WHERE "state" IN ('active', 'blocked');

CREATE INDEX "RepoCheckout_machineId_localPath_idx" ON "RepoCheckout"("machineId", "localPath");

ALTER TABLE "Repo" DROP COLUMN "localPath";

COMMIT;

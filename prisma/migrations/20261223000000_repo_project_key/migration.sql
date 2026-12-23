-- Repos are identified by their hosted project instead of their root commit: projects split from one
-- history share it.
ALTER TABLE "Repo" ADD COLUMN "projectKey" TEXT;

-- Same rules as packages/core/src/git/project-key.ts
UPDATE "Repo" SET "projectKey" = CASE
  WHEN "remoteUrl" ~* '^(https?|ssh|git)://([^/]*@)?[^/:]+(:[0-9]+)?/+.+$' THEN
    lower(regexp_replace(regexp_replace("remoteUrl", '^(https?|ssh|git)://([^/]*@)?([^/:]+)(:[0-9]+)?/+(.+)$', '\3/\5', 'i'), '(\.git)?/*$', ''))
  WHEN "remoteUrl" !~ '://' AND "remoteUrl" ~ '^([^/@:\\]+@)?[^/:@\\]{2,}:/*[^/\\].*$' THEN
    lower(regexp_replace(regexp_replace("remoteUrl", '^([^/@:\\]+@)?([^/:@\\]{2,}):/*([^/\\].*)$', '\2/\3'), '(\.git)?/*$', ''))
  ELSE 'path:' || "localPath"
END;

ALTER TABLE "Repo" ALTER COLUMN "projectKey" SET NOT NULL;

DROP INDEX "Repo_rootCommit_key";

CREATE UNIQUE INDEX "Repo_projectKey_key" ON "Repo"("projectKey");

CREATE INDEX "Repo_rootCommit_idx" ON "Repo"("rootCommit");

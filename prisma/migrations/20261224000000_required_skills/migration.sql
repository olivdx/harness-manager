-- AlterTable
ALTER TABLE "Feature" ADD COLUMN "requiredSkills" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "Repo" ADD COLUMN "requiredSkills" JSONB NOT NULL DEFAULT '[]';

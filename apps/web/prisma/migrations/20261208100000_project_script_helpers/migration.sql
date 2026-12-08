-- Shared helpers: code put before every automation script of the project.
ALTER TABLE "Project" ADD COLUMN "scriptHelpers" TEXT,
ADD COLUMN "scriptHelpersUpdatedAt" TIMESTAMP(3);

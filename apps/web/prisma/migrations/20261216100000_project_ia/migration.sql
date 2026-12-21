-- The project's IA, kept as whole versions: drafted by the AI from the PRD
-- and FRD, imported from the IA template, or edited by hand, and reviewed
-- before it is applied. Applying one writes the project's IA document.
ALTER TYPE "AiJobKind" ADD VALUE 'DRAFT_IA';

CREATE TYPE "IaVersionStatus" AS ENUM ('PROPOSED', 'APPLIED', 'DISCARDED');
CREATE TYPE "IaVersionOrigin" AS ENUM ('AI', 'EXCEL', 'MANUAL');

ALTER TABLE "RequirementDoc" ADD COLUMN "iaManaged" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "IaVersion" (
    "id" TEXT NOT NULL,
    "version" INTEGER,
    "status" "IaVersionStatus" NOT NULL DEFAULT 'PROPOSED',
    "origin" "IaVersionOrigin" NOT NULL,
    "items" JSONB NOT NULL,
    "changes" JSONB,
    "sources" JSONB,
    "summary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "appliedAt" TIMESTAMP(3),
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "appliedById" TEXT,
    "jobId" TEXT,

    CONSTRAINT "IaVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IaVersion_projectId_version_key" ON "IaVersion"("projectId", "version");
CREATE INDEX "IaVersion_projectId_status_idx" ON "IaVersion"("projectId", "status");

ALTER TABLE "IaVersion" ADD CONSTRAINT "IaVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IaVersion" ADD CONSTRAINT "IaVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "IaVersion" ADD CONSTRAINT "IaVersion_appliedById_fkey" FOREIGN KEY ("appliedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "IaVersion" ADD CONSTRAINT "IaVersion_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AiJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

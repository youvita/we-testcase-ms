-- Folders in the test case list: each groups modules, nothing more.
CREATE TABLE "ModuleFolder" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "projectId" TEXT NOT NULL,

    CONSTRAINT "ModuleFolder_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ModuleFolder_projectId_idx" ON "ModuleFolder"("projectId");
CREATE UNIQUE INDEX "ModuleFolder_projectId_name_key" ON "ModuleFolder"("projectId", "name");

ALTER TABLE "ModuleFolder" ADD CONSTRAINT "ModuleFolder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Module" ADD COLUMN "folderId" TEXT;
CREATE INDEX "Module_folderId_idx" ON "Module"("folderId");
ALTER TABLE "Module" ADD CONSTRAINT "Module_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "ModuleFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

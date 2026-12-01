-- Results a client recorded on a UAT checklist, imported by QA.
ALTER TABLE "TestExecution" ADD COLUMN "clientTester" TEXT,
ADD COLUMN "clientChecklistNo" TEXT;

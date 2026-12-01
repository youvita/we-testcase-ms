-- Whether a case's latest result came from the client (an imported UAT
-- checklist): for the list's "Client" marker and "Client feedback" filter.
ALTER TABLE "TestCase" ADD COLUMN "latestFromClient" BOOLEAN NOT NULL DEFAULT false;

UPDATE "TestCase" SET "latestFromClient" = true
WHERE "id" IN (
  SELECT "testCaseId" FROM (
    SELECT DISTINCT ON ("testCaseId") "testCaseId", "clientTester"
    FROM "TestExecution"
    ORDER BY "testCaseId", "executedAt" DESC
  ) AS latest
  WHERE latest."clientTester" IS NOT NULL
);

-- How each test case was made, and by whom; and what wrote each draft.
CREATE TYPE "TestCaseOrigin" AS ENUM ('MANUAL', 'IMPORT', 'COPY', 'ASSISTANT', 'REQUIREMENTS', 'EXPLORE');

ALTER TABLE "TestCase" ADD COLUMN "origin" "TestCaseOrigin",
ADD COLUMN "createdById" TEXT;

ALTER TABLE "TestCaseDraft" ADD COLUMN "origin" "TestCaseOrigin",
ADD COLUMN "createdById" TEXT;

ALTER TABLE "TestCase" ADD CONSTRAINT "TestCase_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TestCaseDraft" ADD CONSTRAINT "TestCaseDraft_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Drafts written so far came from generating (or cite a requirement) or from
-- exploring: the rule the list's Source filter used until now.
UPDATE "TestCaseDraft" d SET "origin" = CASE
  WHEN j."kind" = 'GENERATE_TEST_CASES' OR cardinality(d."requirementIds") > 0 THEN 'REQUIREMENTS'::"TestCaseOrigin"
  ELSE 'EXPLORE'::"TestCaseOrigin"
END
FROM "TestCaseDraft" d2 LEFT JOIN "AiJob" j ON j."id" = d2."jobId"
WHERE d."id" = d2."id";

-- A case made by accepting drafts: from requirements if any of them was,
-- otherwise from exploring; made by whoever accepted it. Other existing cases
-- stay unknown (written or imported before this was recorded).
UPDATE "TestCase" t SET
  "origin" = CASE
    WHEN EXISTS (SELECT 1 FROM "TestCaseDraft" d WHERE d."testCaseId" = t."id" AND d."origin" = 'REQUIREMENTS') THEN 'REQUIREMENTS'::"TestCaseOrigin"
    ELSE 'EXPLORE'::"TestCaseOrigin"
  END,
  "createdById" = (
    SELECT d."reviewedById" FROM "TestCaseDraft" d
    WHERE d."testCaseId" = t."id" ORDER BY d."createdAt" ASC LIMIT 1
  )
WHERE EXISTS (SELECT 1 FROM "TestCaseDraft" d WHERE d."testCaseId" = t."id");

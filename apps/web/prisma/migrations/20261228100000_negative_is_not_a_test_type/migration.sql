-- Negative says whether a case checks that something is refused, not what kind
-- of test it is. It stays only as the case's polarity; drafts get one too.

ALTER TABLE "TestCaseDraft" ADD COLUMN "polarity" "CasePolarity";

-- A label a person already gave stays.
UPDATE "TestCase" SET "polarity" = COALESCE("polarity", 'NEGATIVE'), "testType" = 'FUNCTIONAL' WHERE "testType" = 'NEGATIVE';
UPDATE "TestCaseDraft" SET "polarity" = 'NEGATIVE', "testType" = 'FUNCTIONAL' WHERE "testType" = 'NEGATIVE';

ALTER TYPE "TestType" RENAME TO "TestType_old";
CREATE TYPE "TestType" AS ENUM ('FUNCTIONAL', 'UI', 'INTEGRATION', 'REGRESSION', 'PERFORMANCE', 'SECURITY', 'USABILITY', 'COMPATIBILITY');

ALTER TABLE "TestCase" ALTER COLUMN "testType" DROP DEFAULT;
ALTER TABLE "TestCase" ALTER COLUMN "testType" TYPE "TestType" USING ("testType"::text::"TestType");
ALTER TABLE "TestCase" ALTER COLUMN "testType" SET DEFAULT 'FUNCTIONAL';

ALTER TABLE "TestCaseDraft" ALTER COLUMN "testType" DROP DEFAULT;
ALTER TABLE "TestCaseDraft" ALTER COLUMN "testType" TYPE "TestType" USING ("testType"::text::"TestType");
ALTER TABLE "TestCaseDraft" ALTER COLUMN "testType" SET DEFAULT 'FUNCTIONAL';

DROP TYPE "TestType_old";

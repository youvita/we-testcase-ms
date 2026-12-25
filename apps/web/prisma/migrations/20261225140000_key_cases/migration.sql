-- Key test cases, and whether a case is positive or negative.
CREATE TYPE "CasePolarity" AS ENUM ('POSITIVE', 'NEGATIVE');

ALTER TABLE "TestCase" ADD COLUMN "polarity" "CasePolarity",
ADD COLUMN "isKey" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "TestCase_projectId_isKey_idx" ON "TestCase"("projectId", "isKey");

-- AI job: suggest which cases are key, for QA to review.
ALTER TYPE "AiJobKind" ADD VALUE 'SUGGEST_KEY_CASES';

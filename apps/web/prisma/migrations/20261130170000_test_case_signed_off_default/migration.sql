-- Every test case is signed off as it is made: AI drafts by the Admin who
-- accepts them, other cases on creation.
ALTER TABLE "TestCase" ALTER COLUMN "signedOffAt" SET DEFAULT CURRENT_TIMESTAMP;

UPDATE "TestCase" SET "signedOffAt" = "createdAt" WHERE "signedOffAt" IS NULL;

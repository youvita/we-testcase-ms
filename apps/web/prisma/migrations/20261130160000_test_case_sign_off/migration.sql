-- An Admin (the QA Lead) signs a test case off before PMs test with it.
ALTER TABLE "TestCase" ADD COLUMN "signedOffAt" TIMESTAMP(3),
ADD COLUMN "signedOffById" TEXT;

ALTER TABLE "TestCase" ADD CONSTRAINT "TestCase_signedOffById_fkey" FOREIGN KEY ("signedOffById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Cases from before sign-off existed are already in use: they count as signed off.
UPDATE "TestCase" SET "signedOffAt" = "createdAt";

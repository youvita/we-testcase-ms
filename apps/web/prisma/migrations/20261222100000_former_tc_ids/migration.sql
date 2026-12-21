-- AlterTable
ALTER TABLE "TestCase" ADD COLUMN     "formerTcIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

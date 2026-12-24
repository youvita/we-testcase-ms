-- A declined sign-up is kept, so the person is told so when they sign in.
ALTER TABLE "User" ADD COLUMN "declinedAt" TIMESTAMP(3);

-- People who sign up themselves wait for an Admin. Everyone already here stays as they are.
ALTER TABLE "User" ADD COLUMN "pendingApproval" BOOLEAN NOT NULL DEFAULT false;

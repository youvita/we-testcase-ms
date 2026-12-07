-- Scenarios: named, ordered flows of automated cases (Web, Admin and API
-- mixed). A project's smoke test becomes its first scenario, "Smoke test".
-- The old smoke columns stay for now; nothing reads them any more.
CREATE TABLE "Scenario" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "projectId" TEXT NOT NULL,
    "signInTestCaseId" TEXT,

    CONSTRAINT "Scenario_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ScenarioCase" (
    "position" INTEGER NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "testCaseId" TEXT NOT NULL,

    CONSTRAINT "ScenarioCase_pkey" PRIMARY KEY ("scenarioId","testCaseId")
);

ALTER TABLE "TestRun" ADD COLUMN "scenarioId" TEXT,
ADD COLUMN "scenarioName" TEXT;

CREATE UNIQUE INDEX "Scenario_projectId_name_key" ON "Scenario"("projectId", "name");
CREATE INDEX "Scenario_projectId_position_idx" ON "Scenario"("projectId", "position");
CREATE INDEX "ScenarioCase_scenarioId_position_idx" ON "ScenarioCase"("scenarioId", "position");
CREATE INDEX "ScenarioCase_testCaseId_idx" ON "ScenarioCase"("testCaseId");

ALTER TABLE "Scenario" ADD CONSTRAINT "Scenario_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Scenario" ADD CONSTRAINT "Scenario_signInTestCaseId_fkey" FOREIGN KEY ("signInTestCaseId") REFERENCES "TestCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ScenarioCase" ADD CONSTRAINT "ScenarioCase_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "Scenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScenarioCase" ADD CONSTRAINT "ScenarioCase_testCaseId_fkey" FOREIGN KEY ("testCaseId") REFERENCES "TestCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TestRun" ADD CONSTRAINT "TestRun_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "Scenario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Each project's smoke test, as it was: its cases, their order, its sign-in.
INSERT INTO "Scenario" ("id", "name", "position", "updatedAt", "projectId", "signInTestCaseId")
SELECT 'scn' || replace(gen_random_uuid()::text, '-', ''), 'Smoke test', 0, CURRENT_TIMESTAMP, p."id", p."smokeSignInTestCaseId"
FROM "Project" p
WHERE p."smokeSignInTestCaseId" IS NOT NULL
   OR EXISTS (SELECT 1 FROM "TestCase" t WHERE t."projectId" = p."id" AND t."smokePosition" IS NOT NULL);

INSERT INTO "ScenarioCase" ("position", "scenarioId", "testCaseId")
SELECT (ROW_NUMBER() OVER (PARTITION BY t."projectId" ORDER BY t."smokePosition", t."id") - 1)::INTEGER, s."id", t."id"
FROM "TestCase" t
JOIN "Scenario" s ON s."projectId" = t."projectId" AND s."name" = 'Smoke test'
WHERE t."smokePosition" IS NOT NULL;

-- Smoke test runs so far ran that scenario.
UPDATE "TestRun" r SET "scenarioName" = 'Smoke test', "scenarioId" = s."id"
FROM "Scenario" s
WHERE r."smoke" = true AND s."projectId" = r."projectId" AND s."name" = 'Smoke test';

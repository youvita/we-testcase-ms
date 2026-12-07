import {
  AUTOMATABLE_PLATFORMS,
  looksLikeSignIn,
  type ScenarioCreateInput,
  type ScenarioDto,
  type ScenarioUpdateInput,
  type TestRunDto,
} from "@wetestcase/dto";
import { Prisma } from "@prisma/client";

import { HttpError, badRequest, conflict, notFound } from "@/lib/api";
import { prisma } from "@/lib/prisma";

import { createTestRun } from "./test-run.service";

/**
 * Scenarios: prepared flows of automated cases — Web, Admin and API mixed —
 * that QA puts in order, e.g. "Smoke test" or "QR payment: create, pay,
 * check". A scenario runs one case at a time in its order, every case even
 * after one fails, against one environment, without recording results on the
 * cases. A case can `save()` a value for the cases after it.
 */

const scenarioSelect = {
  id: true,
  name: true,
  signInTestCaseId: true,
  cases: {
    // A case in the trash is left out, and comes back with it.
    where: { testCase: { deletedAt: null } },
    orderBy: { position: "asc" },
    select: {
      testCase: {
        select: {
          id: true,
          tcId: true,
          title: true,
          platform: true,
          module: { select: { name: true } },
          script: { select: { testCaseId: true } },
        },
      },
    },
  },
} satisfies Prisma.ScenarioSelect;

type ScenarioRow = Prisma.ScenarioGetPayload<{ select: typeof scenarioSelect }>;

function toDto(row: ScenarioRow): ScenarioDto {
  return {
    id: row.id,
    name: row.name,
    signInTestCaseId: row.signInTestCaseId,
    cases: row.cases.map(({ testCase: c }) => ({
      id: c.id,
      tcId: c.tcId,
      title: c.title,
      platform: c.platform,
      module: c.module.name,
      hasScript: Boolean(c.script),
    })),
  };
}

export async function listScenarios(projectId: string): Promise<ScenarioDto[]> {
  const rows = await prisma.scenario.findMany({
    where: { projectId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: scenarioSelect,
  });
  return rows.map(toDto);
}

async function getScenario(scenarioId: string): Promise<ScenarioDto> {
  const row = await prisma.scenario.findUnique({ where: { id: scenarioId }, select: scenarioSelect });
  if (!row) throw notFound("Scenario");
  return toDto(row);
}

function nameTaken(error: unknown, name: string): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw conflict(`There is already a scenario named "${name}".`);
  }
  throw error;
}

/** A new, empty scenario, after the project's others. */
export async function createScenario(projectId: string, input: ScenarioCreateInput): Promise<ScenarioDto> {
  const name = input.name.trim();
  const last = await prisma.scenario.aggregate({ where: { projectId }, _max: { position: true } });
  try {
    const created = await prisma.scenario.create({
      data: { projectId, name, position: (last._max.position ?? -1) + 1 },
      select: scenarioSelect,
    });
    return toDto(created);
  } catch (error) {
    nameTaken(error, name);
  }
}

/** Rename it, or replace its cases (in this order) and its sign-in case. */
export async function updateScenario(scenarioId: string, input: ScenarioUpdateInput): Promise<ScenarioDto> {
  const scenario = await prisma.scenario.findUnique({ where: { id: scenarioId }, select: { projectId: true } });
  if (!scenario) throw notFound("Scenario");
  const { projectId } = scenario;

  const ids = input.testCaseIds;
  if (ids) {
    const found = await prisma.testCase.findMany({
      where: { projectId, id: { in: ids }, platform: { in: [...AUTOMATABLE_PLATFORMS] } },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw badRequest("Only this project's Web and API cases can be in a scenario.");
    }
  }

  const signInId = input.signInTestCaseId;
  if (signInId) {
    const signIn = await prisma.testCase.findFirst({
      where: { id: signInId, projectId, platform: "WEB", script: { isNot: null } },
      select: { id: true },
    });
    if (!signIn) throw badRequest("The sign-in case needs a Web automation script.");
  }

  const name = input.name?.trim();
  try {
    await prisma.$transaction([
      prisma.scenario.update({
        where: { id: scenarioId },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(signInId !== undefined ? { signInTestCaseId: signInId } : {}),
        },
      }),
      ...(ids
        ? [
            prisma.scenarioCase.deleteMany({ where: { scenarioId } }),
            prisma.scenarioCase.createMany({
              data: ids.map((testCaseId, position) => ({ scenarioId, testCaseId, position })),
            }),
          ]
        : []),
    ]);
  } catch (error) {
    nameTaken(error, name ?? "");
  }
  return getScenario(scenarioId);
}

/** Its runs stay, under the name it had. */
export async function deleteScenario(scenarioId: string): Promise<void> {
  await prisma.scenario.delete({ where: { id: scenarioId } });
}

/**
 * Start a scenario against the chosen environment — or the project's default
 * (or its only one): in order, every case, signed in once, nothing recorded.
 *
 * Who signs in: the case QA chose; with none chosen, the first login case in
 * the list. With neither, the Web cases would start signed out, so the run is
 * refused with a 409 that says so, unless QA chose to run anyway.
 */
export async function runScenario(
  scenarioId: string,
  userId: string,
  options: { environmentId?: string; withoutSignIn?: boolean } = {},
): Promise<TestRunDto> {
  const scenario = await prisma.scenario.findUnique({
    where: { id: scenarioId },
    select: {
      id: true,
      name: true,
      signInTestCaseId: true,
      project: {
        select: {
          id: true,
          defaultEnvironmentId: true,
          runEnvironments: { select: { id: true }, orderBy: { name: "asc" } },
        },
      },
    },
  });
  if (!scenario) throw notFound("Scenario");
  const { project } = scenario;

  // A chosen one is checked against the project when the run is created.
  const environmentId =
    options.environmentId ??
    project.defaultEnvironmentId ??
    (project.runEnvironments.length === 1 ? project.runEnvironments[0]!.id : null);
  if (!environmentId) {
    throw badRequest(
      project.runEnvironments.length === 0
        ? "This project has no environment to run against. Add one in Environments."
        : `Set the project's default environment first — ${scenario.name} runs against it.`,
    );
  }

  let signInId = scenario.signInTestCaseId;
  if (!signInId) {
    const webCases = await prisma.scenarioCase.findMany({
      where: { scenarioId, testCase: { deletedAt: null, platform: "WEB", script: { isNot: null } } },
      orderBy: { position: "asc" },
      select: { testCase: { select: { id: true, title: true } } },
    });
    signInId = webCases.find((c) => looksLikeSignIn(c.testCase.title))?.testCase.id ?? null;
    if (!signInId && webCases.length > 0 && !options.withoutSignIn) {
      throw new HttpError(
        409,
        `No sign-in case is chosen, and no case in ${scenario.name} logs in. ${
          webCases.length === 1 ? "Its Web case starts" : `Its ${webCases.length} Web cases start`
        } signed out, so any that need a login will fail. Choose a sign-in case, or add a login case to the list.`,
      );
    }
  }

  return createTestRun(
    project.id,
    userId,
    {
      environmentId,
      scope: "cases",
      recordResults: false,
      setupTestCaseId: signInId ?? undefined,
      signInOnce: true,
      inOrder: true,
      liveView: false,
      speed: "normal",
    },
    { scenario: { id: scenario.id, name: scenario.name } },
  );
}

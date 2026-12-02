import { z } from "zod";

import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { assertProjectAccess } from "@/lib/project-access";

type Ctx = { params: Promise<{ projectId: string }> };

/** Just the version, as Edit project sets it: 60 characters at most, as text. */
const versionSchema = z.object({ version: z.string().trim().min(1).max(60) });

/**
 * Set the project's version alone — from an uploaded IA sheet naming a newer
 * Target Version, once the person uploading it says so. Same roles as Edit project.
 */
export const PATCH = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const { version } = versionSchema.parse(await readJson(request));
    await prisma.project.update({ where: { id: projectId }, data: { version } });
    return ok({ version });
  },
);

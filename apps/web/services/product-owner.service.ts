import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { PO_ROLES } from "@/lib/permissions";
import { ROLES } from "@/lib/constants";

/** People on a project: its product owner, its creator, those in charge. */
export function onProject(projectId: string): Prisma.UserWhereInput[] {
  return [
    { ownedProjects: { some: { id: projectId } } },
    { createdProjects: { some: { id: projectId } } },
    { projectRoles: { some: { projectId } } },
  ];
}

/**
 * Who answers a project's questions and verifies its requirements: the POs
 * on it, and its product owner. While it has no PO — or the only one is
 * `exceptId`, who is asking — the admins stand in, so a question always has
 * somewhere to go without reaching the admins every time.
 */
export async function listProjectPos(
  projectId: string,
  exceptId?: string,
): Promise<{ id: string; name: string }[]> {
  const people = await prisma.user.findMany({
    where: {
      isActive: true,
      ...(exceptId ? { NOT: { id: exceptId } } : {}),
      OR: [{ role: ROLES.ADMIN }, { role: ROLES.PO, OR: onProject(projectId) }],
    },
    orderBy: { name: "asc" },
    select: { id: true, name: true, role: true, ownedProjects: { where: { id: projectId }, select: { id: true } } },
  });
  const hasPo = people.some((person) => person.role === ROLES.PO);
  return people
    .filter((person) => !hasPo || person.role === ROLES.PO || person.ownedProjects.length > 0)
    .map(({ id, name }) => ({ id, name }));
}

/** Who can be a project's product owner: active POs, and admins. */
export const productOwnerEligible = {
  isActive: true,
  role: { in: [...PO_ROLES] },
} satisfies Prisma.UserWhereInput;

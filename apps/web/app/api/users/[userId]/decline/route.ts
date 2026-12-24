import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { declineSignUp } from "@/services/user.service";

type Ctx = { params: Promise<{ userId: string }> };

/** Turn down someone waiting for approval. They are told when they try to sign in. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN] }, async (_request, { params }) => {
  const { userId } = await params;
  return ok(await declineSignUp(userId));
});

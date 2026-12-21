import { ok, readJson, route } from "@/lib/api";
import { claudeSignInFinishSchema } from "@/lib/validations";
import { finishClaudeSignIn } from "@/services/claude-connection.service";

/**
 * Finishes the browser sign-in with the code Claude showed. The token stays
 * on the server, checked and stored encrypted; the answer is the connection's
 * status. Up to a minute or so: the CLI is waited on, then the token checked.
 */
export const POST = route({}, async (request, { user }) => {
  const input = claudeSignInFinishSchema.parse(await readJson(request));
  return ok(await finishClaudeSignIn(user.id, input));
});

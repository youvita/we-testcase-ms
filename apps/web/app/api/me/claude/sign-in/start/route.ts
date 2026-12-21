import { ok, route } from "@/lib/api";
import { startClaudeSignIn } from "@/services/claude-connection.service";

/**
 * Starts connecting the signed-in person's Claude subscription from the
 * browser: the server's Claude Code runs `claude setup-token` and its sign-in
 * link comes back. 409 where this server cannot; the dialog then shows the
 * terminal steps.
 */
export const POST = route({}, async (_request, { user }) => ok(await startClaudeSignIn(user.id)));

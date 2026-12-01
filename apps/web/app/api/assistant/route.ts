import { readJson, route } from "@/lib/api";
import { assistantSchema } from "@wetestcase/dto";
import { startAssistant } from "@/services/assistant.service";

/** Streaming needs Node. */
export const runtime = "nodejs";

/**
 * Ask AI from any page. Every role may ask; what it reads is checked against
 * the person's access, and it changes nothing — actions it proposes are
 * confirmed by the person and sent to their own routes.
 */
export const POST = route({}, async (request, { user }) => {
  const input = assistantSchema.parse(await readJson(request));
  return startAssistant(input, user);
});

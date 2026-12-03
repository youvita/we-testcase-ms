import type { AssistantRef } from "@wetestcase/dto";

/**
 * Spread on a box to make it pickable for Ask AI (see page-picker.tsx). A
 * plain module, so server components can mark their boxes too.
 */
export const pickable = (ref: AssistantRef | null | undefined) =>
  ref ? { "data-ai-pick": JSON.stringify(ref) } : {};

import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { testCaseQuerySchema } from "@/lib/validations";
import { createProject, resetDatabase } from "@/test/db";

import { draftReplySchema, parseItems } from "./ai-requirements.service";
import { createAssistantDraft, listPendingDrafts, reviewDrafts, updateDraft } from "./test-case-draft.service";

beforeEach(resetDatabase);

describe("a draft's positive or negative label", () => {
  it("is shown, can be changed, and goes to the case on accept", async () => {
    const { project, owner } = await createProject("Loans");
    const text = { moduleName: "Login", title: "A wrong password is refused", testType: "SECURITY" as const, platform: "WEB" as const };
    const { id } = await createAssistantDraft(project.id, owner.id, { ...text, polarity: "POSITIVE", requirementIds: [] });
    expect((await listPendingDrafts(project.id))[0]).toMatchObject({ testType: "SECURITY", polarity: "POSITIVE" });

    await updateDraft(id, { ...text, polarity: "NEGATIVE" });
    // Left out: kept.
    await updateDraft(id, text);
    const { accepted } = await reviewDrafts(project.id, owner.id, { action: "accept", ids: [id] });
    expect(await prisma.testCase.findUniqueOrThrow({ where: { id: accepted[0]!.testCaseId } })).toMatchObject({
      testType: "SECURITY",
      polarity: "NEGATIVE",
    });
  });

  it("is read from the AI's answer, Negative as a type included", () => {
    const reply = JSON.stringify({
      testCases: [
        { title: "Sign in works", testType: "FUNCTIONAL", polarity: "POSITIVE" },
        { title: "A wrong password is refused", testType: "NEGATIVE" },
        { title: "Sign in page layout", testType: "UI", polarity: "maybe" },
      ],
    });
    expect(parseItems(reply, "testCases", draftReplySchema).map((item) => [item.testType, item.polarity])).toEqual([
      ["FUNCTIONAL", "POSITIVE"],
      ["FUNCTIONAL", "NEGATIVE"],
      ["UI", null],
    ]);
  });

  it("an old link to the Negative type still opens the list", () => {
    expect(testCaseQuerySchema.parse({ testType: "NEGATIVE" }).testType).toBeUndefined();
  });
});

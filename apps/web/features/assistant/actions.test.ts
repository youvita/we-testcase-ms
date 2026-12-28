import { describe as group, expect, it } from "vitest";

import { describe, getField, labelFor, runsAtOnce, setField, shownValue, splitReply, summarise, temporaryPassword } from "./actions";

const links = { "TC-12": "/projects/p1/test-cases/tc12", "F1-03": "/projects/p1/requirements?tab=requirements&focus=r3" };

group("reading Ask AI's answer", () => {
  it("splits the answer into text and the actions it proposes, in order", () => {
    const reply = [
      "TC-12 failed at the search field. I can record that:",
      "```action",
      '{"type":"record_result","testCaseId":"tc12","status":"FAILED","actualResult":"No search field."}',
      "```",
      "And tell the developers:",
      "```action",
      '{"type":"add_comment","testCaseId":"tc12","body":"Search field missing on Customers."}',
      "```",
    ].join("\n");
    const parts = splitReply(reply);
    expect(parts.map((part) => part.kind)).toEqual(["text", "action", "text", "action"]);
    expect(parts[1]).toMatchObject({ index: 0, action: { type: "record_result", status: "FAILED" } });
    expect(parts[3]).toMatchObject({ index: 1, action: { type: "add_comment" } });
  });

  it("refuses an action it does not know, or one that reaches outside the app", () => {
    const parts = splitReply(
      '```action\n{"type":"delete_project","projectId":"p1"}\n```\n```action\n{"type":"open","label":"x","path":"https://evil.example"}\n```\n```action\nnot json\n```',
    );
    expect(parts.map((part) => part.kind)).toEqual(["invalid", "invalid", "invalid"]);
  });

  it("edits a requirement with only the fields it changes, open questions emptied when all are answered", () => {
    const [part] = splitReply(
      '```action\n{"type":"update_requirement","requirementId":"r3","changes":{"acceptanceCriteria":"- 200 with access_token","openQuestions":""}}\n```',
    );
    expect(part).toMatchObject({ kind: "action", action: { type: "update_requirement", changes: { openQuestions: "" } } });
    const card = describe(
      { type: "update_requirement", requirementId: "r3", changes: { acceptanceCriteria: "- 200 with access_token", openQuestions: "" } },
      links,
    );
    expect(card.title).toBe("Edit F1-03");
    expect(card.fields.map((field) => field.key)).toEqual(["changes.acceptanceCriteria", "changes.openQuestions"]);
    expect(splitReply('```action\n{"type":"update_requirement","requirementId":"r3","changes":{}}\n```')[0]?.kind).toBe("invalid");
  });

  it("hides a block still being written instead of showing raw JSON", () => {
    expect(splitReply('Here it is:\n```action\n{"type":"add_com', true)).toEqual([{ kind: "text", text: "Here it is:" }]);
  });

  it("names cases and requirements on the card by their TC ID and code", () => {
    expect(labelFor("tc12", links)).toBe("TC-12");
    expect(labelFor("r3", links)).toBe("F1-03");
    expect(
      describe({ type: "record_result", testCaseId: "tc12", status: "FAILED", actualResult: "No search field." }, links),
    ).toMatchObject({ title: "Record a result on TC-12", confirm: "Record" });
    expect(describe({ type: "ask_po", requirementId: "r3", body: "Max length?" }, links).title).toBe(
      "Ask the PO about F1-03",
    );
  });

  it("sends a new test case to Review drafts, naming the requirements it verifies", () => {
    const action = {
      type: "create_test_case" as const,
      projectId: "p1",
      moduleName: "Login",
      title: "A wrong code is rejected",
      requirementIds: ["r3", "F1-03"],
    };
    expect(describe(action, links)).toMatchObject({ title: "Draft a test case", confirm: "Send to Review drafts" });
    expect(summarise(action, links)).toBe(
      "Drafted a test case — Title: A wrong code is rejected · Module: Login · Verifies: F1-03, F1-03",
    );
  });

  it("reads Negative as a label, not a test type", () => {
    const reply = '```action\n{"type":"create_test_case","projectId":"p1","moduleName":"Login","title":"A wrong code is rejected","testType":"NEGATIVE"}\n```';
    expect(splitReply(reply)[0]).toMatchObject({ kind: "action", action: { testType: "FUNCTIONAL", polarity: "NEGATIVE" } });
  });

  it("lets every field be changed before confirming, and asks the person for a new user's password", () => {
    const action = { type: "create_user" as const, name: "Tester Boom", username: "tboom", email: "tboom@example.com", role: "QA" as const };
    const card = describe(action, {}, []);
    expect(card.fields.map((field) => [field.key, field.kind])).toEqual([
      ["name", "text"],
      ["username", "text"],
      ["email", "text"],
      ["role", "select"],
      ["password", "password"],
    ]);
    // The AI never writes a password; one it slipped in is not kept.
    expect(splitReply('```action\n{"type":"create_user","name":"A B","username":"ab1","email":"a@b.c","role":"QA","password":"secret123"}\n```')[0]).toMatchObject({
      kind: "action",
      action: { type: "create_user", name: "A B" },
    });
    expect(JSON.stringify(splitReply('```action\n{"type":"create_user","name":"A B","username":"ab1","email":"a@b.c","role":"QA","password":"secret123"}\n```'))).not.toContain("secret123");

    const edited = setField(action, "role", "DEVELOPER");
    expect(getField(edited, "role")).toBe("DEVELOPER");
    const changes = setField({ type: "update_user", userId: "u1", changes: { role: "QA" } }, "changes.isActive", false);
    expect(changes).toEqual({ type: "update_user", userId: "u1", changes: { role: "QA", isActive: false } });
  });

  it("names people on a card, not their ids", () => {
    const people = [
      { id: "u1", name: "Alice Admin", role: "ADMIN" },
      { id: "u2", name: "Quinn Tester", role: "QA" },
    ];
    expect(describe({ type: "update_user", userId: "u2", changes: { isActive: false } }, {}, people).title).toBe("Change Quinn Tester");
    expect(shownValue(["u1", "u2"], people)).toBe("Alice Admin, Quinn Tester");
    expect(shownValue(["WEB", "IOS"], people)).toBe("Web, iOS");
  });

  it("does changes at once, and says what was done in a line", () => {
    const people = [{ id: "u3", name: "Tester Boom", role: "QA" }];
    const rename = { type: "update_user" as const, userId: "u3", changes: { name: "Boom" } };
    expect(runsAtOnce(rename)).toBe(true);
    // A new user is made at once too, with a password the app makes; a page waits to be opened.
    expect(runsAtOnce({ type: "create_user", name: "A B", username: "ab1", email: "a@b.c", role: "QA" })).toBe(true);
    const made = temporaryPassword();
    expect(made).toMatch(/^[A-Za-z2-9]{12}$/);
    expect(temporaryPassword()).not.toBe(made);
    expect(runsAtOnce({ type: "open", label: "Users", path: "/admin/users" })).toBe(false);

    expect(summarise(rename, {}, people)).toBe("Changed Tester Boom — Name: Boom");
    expect(summarise({ type: "update_user", userId: "u3", changes: { isActive: false } }, {}, people)).toBe(
      "Changed Tester Boom — Account: Disabled",
    );
    expect(
      summarise({ type: "record_result", testCaseId: "tc12", status: "FAILED", actualResult: "No search field." }, links),
    ).toBe("Recorded a result on TC-12 — Result: Failed · Actual result: No search field.");
  });

  it("sends the AI back to a case's script with what QA told Ask AI", () => {
    const action = { type: "keep_trying", testCaseId: "tc12", jobId: "job1", hint: "The header X-Api-Key is required." } as const;
    expect(describe(action, links)).toMatchObject({
      title: "Send the AI back to the script of TC-12",
      confirm: "Keep trying",
      fields: [{ key: "hint", kind: "textarea", required: true }],
    });
    expect(summarise(action, links)).toBe(
      "Sent the AI back to the script of TC-12 — What the AI should know: The header X-Api-Key is required.",
    );
    expect(splitReply(`I'll send it back.\n\`\`\`action\n${JSON.stringify(action)}\n\`\`\``)[1]).toMatchObject({
      kind: "action",
      action,
    });
  });

  it("reads a question the AI asks before acting, with its answers to click", () => {
    const parts = splitReply(
      'Sure.\n```ask\n{"question":"Which role should the new user have?","options":["Admin","QA","Developer"]}\n```',
    );
    expect(parts).toEqual([
      { kind: "text", text: "Sure." },
      { kind: "ask", question: "Which role should the new user have?", options: ["Admin", "QA", "Developer"] },
    ]);
    // A question to type the answer to has no options; one still being written is not shown.
    expect(splitReply('```ask\n{"question":"What is their name?"}\n```')).toEqual([
      { kind: "ask", question: "What is their name?", options: [] },
    ]);
    expect(splitReply('One moment.\n```ask\n{"question":"Wh', true)).toEqual([{ kind: "text", text: "One moment." }]);
  });

  it("reads a question or action the AI wrote the wrong way, instead of showing raw JSON", () => {
    const ask = { kind: "ask", question: "Which role should Boom have?", options: ["Admin", "QA", "Developer"] };
    const json = '{"question":"Which role should Boom have?","options":["Admin","QA","Developer"]}';
    // On the fence line; as json; with no language; with no fence at all, a stray backtick after it.
    expect(splitReply("```ask " + json + "```")).toEqual([ask]);
    expect(splitReply("```json\n" + json + "\n```")).toEqual([ask]);
    expect(splitReply("```\n" + json + "\n```")).toEqual([ask]);
    expect(splitReply("Got it.\n" + json + "\n`")).toEqual([{ kind: "text", text: "Got it." }, ask]);
    // Opened but closed with a single backtick, as in the answer that showed raw JSON.
    expect(splitReply("```ask\n" + json + "\n`")).toEqual([ask]);
    // A stray backtick left on its own after the question is not shown.
    expect(splitReply("```ask\n" + json + "\n```\n` ")).toEqual([ask]);
    expect(splitReply('```action {"type":"add_comment","testCaseId":"tc1","body":"Hi"}```')[0]).toMatchObject({
      kind: "action",
      action: { type: "add_comment" },
    });
    // Other code stays code, in the text.
    expect(splitReply("Use:\n```ts\nawait page.goto('/');\n```")).toEqual([
      { kind: "text", text: "Use:\n```ts\nawait page.goto('/');\n```" },
    ]);
  });
});


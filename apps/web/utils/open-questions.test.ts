import { describe, expect, it } from "vitest";

import { addQuestions, askedQuestions, distributeQuestions, withoutQuestions, mergeQuestions, questionLines, splitOpenQuestions } from "./open-questions";

describe("splitOpenQuestions", () => {
  it("moves the sentence naming a gap, and keeps the checks", () => {
    const result = splitOpenQuestions({
      expectedResult:
        "Focus moves into the dialog and both choices can be reached by keyboard. Activating cancel closes the dialog. Focus order and the default focused choice are not specified (confirm with PO)",
      openQuestions: null,
    });
    expect(result.expectedResult).toBe(
      "Focus moves into the dialog and both choices can be reached by keyboard. Activating cancel closes the dialog.",
    );
    expect(result.openQuestions).toBe("- Focus order and the default focused choice are not specified.");
  });

  it("keeps a marked check and asks the PO to confirm it", () => {
    const result = splitOpenQuestions({
      expectedResult:
        "The customer is created without a duplicate error. The new record appears in the list (confirm with PO).",
    });
    expect(result.expectedResult).toBe("The customer is created without a duplicate error. The new record appears in the list.");
    expect(result.openQuestions).toBe("- Confirm with the PO: The new record appears in the list.");
  });

  it("handles steps, other markers, and questions already there", () => {
    const result = splitOpenQuestions({
      steps: "1. Open Customers.\n2. Send DELETE to the delete endpoint (confirm endpoint with dev).",
      preconditions: "A customer exists. The admin role name is unclear (assumption — confirm with PO)",
      openQuestions: "- Which roles may delete?",
    });
    expect(result.steps).toBe("1. Open Customers.\n2. Send DELETE to the delete endpoint.");
    expect(result.preconditions).toBe("A customer exists.");
    expect(result.openQuestions).toBe(
      "- Which roles may delete?\n- The admin role name is unclear.\n- Confirm with the developers: Send DELETE to the delete endpoint.",
    );
  });

  it("reads a marker after the full stop as meaning the sentence before it", () => {
    const result = splitOpenQuestions({
      expectedResult:
        "The total count drops by one. If the last item on a page was deleted, the user lands on a valid page. (confirm with PO)",
    });
    expect(result.expectedResult).toBe("The total count drops by one. If the last item on a page was deleted, the user lands on a valid page.");
    expect(result.openQuestions).toBe(
      "- Confirm with the PO: If the last item on a page was deleted, the user lands on a valid page.",
    );
  });

  it("moves a sentence that is itself the question, and leaves steps that only say confirm", () => {
    const result = splitOpenQuestions({
      steps: "1. Press Delete.\n2. Confirm with Enter.",
      expectedResult: "The home page opens. Home page content is to be confirmed with PO.",
    });
    expect(result.steps).toBe("1. Press Delete.\n2. Confirm with Enter.");
    expect(result.expectedResult).toBe("The home page opens.");
    expect(result.openQuestions).toBe("- Home page content is to be confirmed with PO.");
  });

  it("keeps a step whose note in brackets says what to confirm, and asks that", () => {
    const result = splitOpenQuestions({
      steps:
        "2. Find the customer.\n3. Use the delete action for that customer (confirm with PO where it is, for example a row action or the detail view).\n4. Confirm the deletion.",
      openQuestions: null,
    });
    expect(result.steps).toBe(
      "2. Find the customer.\n3. Use the delete action for that customer.\n4. Confirm the deletion.",
    );
    expect(result.openQuestions).toBe(
      "- Confirm with the PO where it is, for example a row action or the detail view.",
    );
  });

  it("does not end a sentence at \"e.g.\"", () => {
    const result = splitOpenQuestions({
      expectedResult: "It is allowed. The list already shows duplicates, e.g. 85570922049 on two rows (confirm with PO).",
      openQuestions: null,
    });
    expect(result.openQuestions).toBe(
      "- Confirm with the PO: The list already shows duplicates, e.g. 85570922049 on two rows.",
    );
  });

  it("leaves text without a marker exactly as it was", () => {
    const testCase = { expectedResult: "An error says the amount is undefined.", openQuestions: null };
    expect(splitOpenQuestions(testCase)).toEqual(testCase);
  });
});

describe("one home for each open question", () => {
  it("reads one question per line, without bullets or numbers", () => {
    expect(questionLines("- First?\n\n2. Second?\n* Third?\nFourth?")).toEqual(["First?", "Second?", "Third?", "Fourth?"]);
    expect(questionLines(null)).toEqual([]);
  });

  it("merges lists, each question once", () => {
    expect(mergeQuestions("- Paginated?", null, "1. paginated\n2. Empty state?")).toBe("- Paginated?\n- Empty state?");
    expect(mergeQuestions(null, "")).toBeNull();
  });

  it("puts an edited list back on the requirements that hold it", () => {
    const result = distributeQuestions("- Paginated?\n- Sortable?\n- Which browsers?", [
      { id: "F1", text: "- Paginated?\n- Empty state?" },
      { id: "F2", text: "- Sortable?" },
    ]);
    // F1 loses the question taken off the list and takes the new one; F2 is as it was.
    expect(result.get("F1")).toBe("- Paginated?\n- Which browsers?");
    expect(result.get("F2")).toBe("- Sortable?");
    expect(distributeQuestions("", [{ id: "F1", text: "- Paginated?" }]).get("F1")).toBeNull();
  });

  it("adds new questions after a requirement's own, as written", () => {
    expect(addQuestions("Is it paginated?", "- is it paginated\n- Empty state?")).toBe("Is it paginated?\n- Empty state?");
    expect(addQuestions(null, "- Empty state?")).toBe("- Empty state?");
    expect(addQuestions("- Kept", null)).toBe("- Kept");
  });
});

describe("open questions a question to the PO settled", () => {
  const open = "- Format, length and allowed characters of Biller ID are not specified\n- Is the list sortable?";
  const asked =
    "Could you clarify:\n1. Format, length and allowed characters of Biller ID are not specified?\n2. Should the Check button turn blue?";

  it("finds the open questions a question asked", () => {
    expect(askedQuestions(open, asked)).toEqual([
      "Format, length and allowed characters of Biller ID are not specified",
    ]);
    expect(askedQuestions(null, asked)).toEqual([]);
  });

  it("takes them off the list", () => {
    expect(withoutQuestions(open, ["format, length and allowed characters of biller id are not specified?"])).toBe(
      "- Is the list sortable?",
    );
    expect(withoutQuestions("- Only one?", ["Only one"])).toBeNull();
    expect(withoutQuestions("Kept as written", ["Other"])).toBe("Kept as written");
  });
});

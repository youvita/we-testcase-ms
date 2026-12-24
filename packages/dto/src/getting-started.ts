/**
 * Getting started, step by step, for each role: the order new people do things
 * in. One list for both Ask AI (which walks someone through it and checks where
 * a project stands) and the user guide, so the two never disagree.
 *
 * `how` is the way to do it in the app, with **bold** for what is on screen.
 */

export type GettingStartedRole = "ADMIN" | "PO" | "QA" | "DEVELOPER";

export type GettingStartedStep = { title: string; how: string };

export const GETTING_STARTED: Record<GettingStartedRole, { who: string; steps: GettingStartedStep[] }> = {
  ADMIN: {
    who: "Admin — runs the system",
    steps: [
      {
        title: "Add your team",
        how: "Go to **Users** and choose **Add user** for each person, or approve the people who signed up themselves. Pick their role: **PO** for the PO, the PM and the QA Lead, **QA** for testers, **Developer** for developers. Add the PO before you create a project, so you can choose them as its product owner.",
      },
      {
        title: "Create the project",
        how: "**Projects** → **New project**: its name and version, the platforms it is tested on, the **product owner (PO)** and the people in charge. Everyone but Admins opens only the projects they are in.",
      },
      {
        title: "Follow the testing",
        how: "The **Dashboard** and the project's **Failed & blocked** page show where testing stands. The PO verifies the requirements and accepts the test cases; you can too.",
      },
    ],
  },
  PO: {
    who: "PO — also the PM and the QA Lead",
    steps: [
      {
        title: "Open your project",
        how: "**Projects** lists the projects you are in. To start a new one, choose **New project**, pick its **product owner (PO)** and add the people in charge.",
      },
      {
        title: "Get the requirements",
        how: "On the project's **Requirements** page, under **Documents**, download the **IA template** for the PM to fill in and approve, or upload the PRD or FRD. The AI reads it into requirements.",
      },
      {
        title: "Verify the requirements",
        how: "Under **Requirements**, read each one and choose **Verify** when it is right. Answer the questions QA asked you; when you have a question yourself, **Ask the PO** — another PO answers it.",
      },
      {
        title: "Accept the test cases",
        how: "Under **Review drafts**, accept the drafts that are right (accepting signs them off) and reject the rest.",
      },
      {
        title: "Follow the testing",
        how: "The **Dashboard** and the project's **Failed & blocked** page show where testing stands. For the client's UAT, **Excel** → **For the client** gives the checklist.",
      },
    ],
  },
  QA: {
    who: "QA",
    steps: [
      {
        title: "Open your project",
        how: "**Projects** lists the projects you are in. To start a new one, choose **New project** and pick its **product owner (PO)**. The PO must already have an account with the PO role.",
      },
      {
        title: "Add an environment",
        how: "The project's **Environments** page: the site's address and the test logins. Automation and the AI's checks of the app use it.",
      },
      {
        title: "Upload the requirements",
        how: "**Requirements** → **Documents**: the filled-in IA sheet, or the PRD or FRD. The AI reads it into requirements.",
      },
      {
        title: "Ask about what is unclear",
        how: "On a requirement, **Ask the PO**. The PO answers in the thread; then they can verify it.",
      },
      {
        title: "Get the test cases",
        how: "Have the AI draft cases from the verified requirements, then accept the good ones under **Review drafts**. You can also write cases yourself or import them from Excel on **Test cases**.",
      },
      {
        title: "Run the tests and record results",
        how: "Open a test case and record **Passed**, **Failed** or **Blocked**, with what happened and screenshots. Web and API cases can also run as scripts on **Automation**.",
      },
      {
        title: "Retest the fixes",
        how: "**Failed & blocked** lists what is waiting. When a developer marks a case **Fixed**, you are notified: test it again and record the new result.",
      },
      {
        title: "Hand over to the client",
        how: "**Test cases** → **Excel** → **For the client** gives the UAT checklist; import the client's results back the same way.",
      },
    ],
  },
  DEVELOPER: {
    who: "Developer",
    steps: [
      {
        title: "Open your project",
        how: "**Projects** lists the ones you are in charge of.",
      },
      {
        title: "See what failed",
        how: "The project's **Failed & blocked** page lists every case whose latest result is Failed or Blocked. **Export** downloads it as a report.",
      },
      {
        title: "Read the failure",
        how: "Open a case: its steps, the actual result, screenshots and the discussion. On an automation run, open the failure and ask **Ask AI** why it failed.",
      },
      {
        title: "Say where the fix stands",
        how: "Set the case's fix status: **Investigating** while you work on it, then **Fixed** — QA is notified to retest it. Or **Won't fix** / **Not a bug**, with a comment saying why.",
      },
      {
        title: "Talk it through",
        how: "Comment on the case to ask QA or answer them; they are notified.",
      },
    ],
  },
};

/** The steps as plain text, for Ask AI's instructions. */
export function gettingStartedText(role: GettingStartedRole): string {
  const { who, steps } = GETTING_STARTED[role];
  return [
    `Getting started, for ${who}:`,
    ...steps.map((step, index) => `${index + 1}. ${step.title} — ${step.how.replace(/\*\*/g, "")}`),
  ].join("\n");
}

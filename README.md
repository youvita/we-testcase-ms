# WeTestCase — Online Test Case Management

A web-based test case management system that replaces Excel-based test execution
while letting teams keep using their existing Excel templates.

QA imports a spreadsheet, executes the cases online, and developers get a live
read-only view of what is failing. Nobody edits a shared `.xlsx` mid-cycle again.

QA can also start from the PRD or FRD instead of a spreadsheet: Claude reads the
document into testable requirements and drafts black-box test cases for them,
which QA reviews before they join the test plan. Every case traces back to the
requirements it verifies.

This is **not** a bug tracker.

---

## Stack

| Layer      | Choice                                        |
| ---------- | --------------------------------------------- |
| Layout     | **npm workspaces monorepo** (`apps/*`, `packages/*`) |
| Web app    | **Next.js 15** (App Router) + React 19 — `apps/web` |
| Shared DTOs| **`@wetestcase/dto`** — Zod schemas, enums, pure response types |
| Language   | TypeScript (`strict`, `noUncheckedIndexedAccess`) |
| Styling    | Tailwind CSS v3 + shadcn/ui (new-york)        |
| Database   | PostgreSQL via Prisma 6 (`apps/web/prisma`)   |
| Auth       | Better Auth (email + password)                |
| Excel      | SheetJS (`xlsx`)                              |
| PDF        | `pdf-lib`                                     |
| Charts     | Recharts                                      |
| Validation | Zod (dto package) + react-hook-form           |

---

## Repository layout

```
we-testcase-ms/
  apps/web/              # Next.js app (UI, API routes, services, Prisma)
  apps/runner/           # Automation runner (Playwright), separate container
  packages/dto/          # Shared DTOs (@wetestcase/dto)
  deploy/                # Mac mini + Cloudflare hosting scripts
  docker-compose*.yml
  package.json           # workspace root — run scripts from here
```

Import shared contracts anywhere:

```ts
import { testCaseSchema, type TestCaseInput, ROLES } from "@wetestcase/dto";
```

`apps/web` still re-exports many of these via `@/lib/validations`, `@/lib/constants`,
and `@/types` for existing app code.

---

## Getting started

### 1. Install (monorepo root)

```bash
npm install
```

### 2. Configure

Next.js loads env from **`apps/web`**:

```bash
cp .env.example apps/web/.env
# or: cp apps/web/.env.example apps/web/.env
```

Then set a real auth secret:

```bash
openssl rand -base64 32
```

Paste the result into `BETTER_AUTH_SECRET`.

### 3. Start PostgreSQL

A `docker-compose.yml` is included, and its credentials already match the
`DATABASE_URL` in `.env.example`:

```bash
docker compose up -d
```

Using your own Postgres instead? Just point `DATABASE_URL` at it.

### 4. Create the schema

```bash
npm run db:migrate
```

> This project ships the Prisma **schema** rather than a committed migration
> history — the command above generates the initial migration against your
> database. For a throwaway environment, `npm run db:push` is faster.

### 5. Seed demo data (optional)

```bash
npm run db:seed
```

Creates one project (6 modules, 20 test cases, execution history) and three
accounts — one per role:

| Email                 | Password       | Role      |
| --------------------- | -------------- | --------- |
| `admin@example.com`   | `Password123!` | Admin     |
| `po@example.com`      | `Password123!` | PO        |
| `qa@example.com`      | `Password123!` | QA        |
| `dev@example.com`     | `Password123!` | Developer |

Change these before deploying anywhere real.

### 6. Run

```bash
npm run dev
```

Open http://localhost:3000.

---

## Production (Cloudflare + Mac mini)

Self-host on a Mac mini. **No domain purchase required** for the free path
(Cloudflare `*.trycloudflare.com`).

Day-to-day deploys are **GitHub Actions**: push (or merge) to `main` and the
Mac mini self-hosted runner rebuilds the app. The Cloudflare tunnel is not
restarted.

First-time host setup:

```bash
chmod +x deploy/scripts/*.sh deploy/entrypoint.sh
./deploy/scripts/setup-mac-mini.sh
# edit .env.production — set DB password; leave public URLs empty
npm run docker:stack:up

# Terminal 1 — start once, leave it running
npm run tunnel:free
# copy the https://….trycloudflare.com URL

# One-time: register the GitHub Actions runner (see deploy/README.md)
./deploy/scripts/install-github-runner.sh \
  --url https://github.com/youvita \
  --token <registration-token>
```

After that, merge to `main` instead of running `docker:stack:up` by hand.
Manual fallback: **Actions → CI/CD → Run workflow**, or `npm run docker:stack:up`.

Full guide (CI/CD, free tunnel, optional fixed domain): [deploy/README.md](deploy/README.md).

---

## Roles

Enforced centrally in [`lib/permissions.ts`](lib/permissions.ts) — API routes
and pages both derive their decisions from it, so the read-only guarantee lives
in one place.

| Capability                          | Admin | PO  | QA  | Developer |
| ----------------------------------- | :---: | :-: | :-: | :-------: |
| Open projects                       | all   | own | own |    own    |
| View cases, results, comments, screenshots | ✓ | ✓ |  ✓  |     ✓     |
| Comment on test cases               |   ✓   |  ✓  |  ✓  |     ✓     |
| Download Excel/PDF reports          |   ✓   |  ✓  |  ✓  |     ✓     |
| Check a KHQR image                  |   ✓   |  ✓  |  ✓  |     ✓     |
| Create/edit projects & modules      |   ✓   |  ✓  |  ✓  |     —     |
| Import Excel, edit test cases       |   ✓   |  ✓  |  ✓  |     —     |
| Requirements, AI drafts, automation |   ✓   |  ✓  |  ✓  |     —     |
| Record execution results            |   ✓   |  ✓  |  ✓  |     —     |
| Edit or delete someone else's result |  ✓   |  —  |  —  |     —     |
| Mark a case as retesting            |   ✓   |  ✓  |  ✓  |     —     |
| Set the other fix statuses          |   ✓   |  ✓  |  —  |     ✓     |
| Ask the PO                          |   ✓   |  ✓  |  ✓  |     —     |
| Answer as the PO, verify requirements, accept drafts | ✓ | ✓ | — | — |
| Delete a project                    |   ✓   |  —  |  —  |     —     |
| Manage users and roles, approve sign-ups | ✓ | —  |  —  |     —     |

"Own" projects are those a person created, is the product owner of, or is in
charge of. The PO role is for the PO, the PM and the QA Lead; a project can have
several. Questions go to the POs on the project, or to the Admins while it has
none. An unknown role is treated as Developer.

Someone who signs up at `/register` cannot sign in until an Admin approves them
on **Users** and chooses their role. A declined sign-up is kept as **Declined**, so
the person is told when they sign in; approve it later, or delete it to let them
sign up again. `role`, `isActive` and `pendingApproval` are
declared `input: false` in the Better Auth config, so a client cannot set its own.

---

## Excel import

Upload your existing template — headings are matched case- and
punctuation-insensitively, so `TC ID`, `tc_id`, `Test Case ID` and `Case No.`
all resolve to the same field.

| Canonical field  | Accepted headings (examples)                          |
| ---------------- | ----------------------------------------------------- |
| `tcId`           | TC ID, Test Case ID, Case No., ID, No.                |
| `module`         | Module, Feature, Functionality, Component, Screen      |
| `title`          | Test Case, Description, Test Scenario, Summary         |
| `preconditions`  | Preconditions, Prerequisite, Setup, Given              |
| `steps`          | Steps, Test Steps, Procedure, Action, When             |
| `expectedResult` | Expected Result, Expected Output, Then                 |
| `testType`       | Test Type, Type, Category                              |
| `polarity`       | Pos / Neg, Polarity                                    |
| `priority`       | Priority, Severity, Importance, Risk                   |

Priority values are normalised generously: `P0`/`Blocker`/`Critical` → `CRITICAL`,
`Major` → `HIGH`, `Normal` → `MEDIUM`, `Minor`/`Trivial` → `LOW`.

*Pos / Neg* is Positive or Negative. A sheet that says *Negative* under Test Type
instead is read as a negative Functional case. Left blank, a case already in the
project keeps its label.

Import behaviour:

- A title/logo row above the real headings is skipped — the header row is
  detected by scanning the first 20 rows.
- Blank rows are skipped and counted.
- A TC ID repeated **within the file** keeps its first occurrence.
- A TC ID that already exists **in the project** is either skipped or updated,
  your choice at upload time.
- Rows with content but no TC ID are imported as `ROW-<n>` and flagged.
- Modules named in the sheet are created automatically.
- **Re-importing never overwrites recorded results** — status, timestamps and
  execution history are untouched.
- The whole import runs in one transaction, so a failure leaves no partial data.
- Every decision is reported in an import summary, including which columns were
  ignored.

Grab a starter file from **Download a blank template** in the import dialog, or
`GET /api/import-template`.

---

## Reports

Both are readable by all three roles.

**Excel** (`/api/projects/:id/reports/excel`) — three sheets: Summary (project
metadata, execution statistics, per-module progress), Test Cases (every case with
its latest result, comment, tester and screenshot names, with an autofilter), and
Failed & Blocked.

**PDF** (`/api/projects/:id/reports/pdf`) — project summary, execution
statistics with a stacked status bar, per-module progress table, then each failed
and blocked case with expected vs actual result and the QA comment.

---

## Requirements & AI

Project → **Requirements** (`/projects/:id/requirements`).

The page has three steps.

1. **Documents** — upload the PRD and FRD (PDF, Word `.docx` or Markdown `.md`), the IA
   (Excel, from the IA template) and any API spec (Swagger / OpenAPI or a
   Postman collection as `.json` / `.yaml`, or an API spec laid out in Excel),
   one file or several at once, or paste the text. Other formats (CSV,
   plain text, HTML) are refused. Only the extracted text is kept;
   scanned PDFs need OCR first. The same text twice is refused. What happens next
   depends on the type:
   - **FRD** — the [IA](#the-ia) is generated from it straight away (with the
     PRDs as background) and waits for review. An FRD that should not go into
     the IA can be read directly instead (its ⋯ menu).
   - **Development request** (`DR-….md` or `dev-request.md` from WE-ADP
     Builder) — an FRD for one change. Without an IA it is read directly into
     requirements; with one it updates the IA like any FRD. Either way its
     [impact on the test cases](#impact-of-a-change) and its
     [test coverage](#test-coverage-of-a-document) are checked straight away, in
     one go.
     The same DR number twice is refused: a corrected one goes up as a new
     version, which must carry the same DR number. The Builder's own Korean labels are saved in English (a fixed word
     list, `utils/dev-request.ts`), and what Claude writes from it is in English.
   - **PRD** — product background for the AI; it is not read into requirements.
   - **API spec, other specs** — read straight into requirements, one per
     endpoint or section.

   Only a PDF, Word, Markdown or pasted document has its type chosen (Detect, PRD or
   FRD); Detect looks for "PRD" or "FRD" in the name and first page and falls
   back to reading it directly. A Swagger / OpenAPI or Postman file, or a
   spreadsheet that is not the IA template, always goes up as an API or other
   spec.
2. **Requirements** — one list to work from: the IA's features and
   sub-features (grouped by module) and the requirements read directly. Each has
   a code, title, description, acceptance criteria and the *open questions* a
   tester would need answered. The PO verifies them; select some (*Select all*
   takes every page of the current filter, and what is selected on other pages
   is counted above the list), pick platform
   and depth, and Claude drafts black-box cases (preconditions, steps with test
   data, expected result, type, priority, module). Drafting again never
   replaces anything: Claude is told the requirement's test cases and the
   drafts still waiting for review, and is asked not to duplicate them.
3. **Test case drafts** — each draft says where it came from, and the *AI
   runs* filter lists the runs newest first. Edit, accept or reject, one by one
   or in bulk. Accepting creates the test case (and its module if new) with a TC
   ID from its requirement, e.g. `TC-1.2-01` or `TC-FR-012-01` (the module's
   prefix box sets another), linked for traceability. Nothing the AI writes
   becomes a test case without this step.

Running AI jobs and the last three results sit above the tabs; a result can be
dismissed (in this browser only). **View history** opens **AI job history**
(`/projects/:id/requirements/ai-jobs`): every job as a table — status, job,
result, who started it, when and how long it took — filtered by search, job
type, status and person, paged, with the filters in the URL. A failed job can
be started again from there, and a failure a later run redid is marked *Fixed
later*.

A document read directly takes a new version with **Upload new version** (⋯):
the old text is kept, Claude reads the new one against the requirements found
before so the same requirement keeps its code, and each is marked **New in
v3**, **Changed in v3** (with a before/after diff) or **Not found in v3**; a
likely rename asks QA to confirm. Nothing is deleted — QA confirms a
requirement *removed* or keeps it, and links to test cases stay on the
requirement. When a requirement's text changes (a new version, an IA change, a
hand edit or a merge) or it is removed, the test cases that verify it are
flagged **Requirement changed** or **removed** — on the list, with a filter,
and on the case with what changed. Editing the case, *Still correct* or
*Move to Trash* clears it.

### Impact of a change

A change that arrives as a document of its own flags no test case, because the
cases it outdates are linked to other documents. **Check impact** (a button on a
development request, in the ⋯ menu of any other FRD or spec) has Claude read the
document against every test case in the project and suggest, for review:

- **Update** — cases whose text is now wrong, with a before/after diff.
  Accepting saves it (QA can edit it first) and links the case to the document's
  requirements.
- **No longer needed** — cases whose behaviour is gone. Accepting moves them to
  the Trash.
- **New** — a case for each point of the document that no case covers.
  A PO or an Admin accepting one makes it a test case straight away. Accepted
  by QA, or for a requirement the PO has not verified, it waits in Test case
  drafts like any other draft. In a project with an IA it gets the number and
  the place of the IA item it tests (TC-2.2.1-01, in *2.2 New Loan
  Application*), shown before it is accepted. It is not linked to that item's
  requirement: *Link to IA* does that.

Nothing changes until a suggestion is accepted, and each records who decided it.
What the document leaves open for a case is added to the open questions the PO
answers. A suggestion for a case edited since the check cannot be accepted, nor
one from an older version of the document: check again. The review lists every
case that was read, since the AI can miss one.

### Test coverage of a document

**Coverage** (a button on a development request, in the ⋯ menu of any other FRD
or spec) answers whether everything a document asks for is tested. Claude lists
each point a tester can check, with the document's own words, then reads every
test case in the project against them, whatever each is linked to. The AI then
takes a second look at the points still open and decides them, so each is:

- **Covered** — with the test cases that check it, also when they check a rule
  only by its outcome (an amount that is right only under the new formula).
- **Not needed** — nothing a tester sees would show it is wrong, so only a
  developer can check it, with the reason. A field of an API response is one
  of these unless API is among the project's platforms.
- **Needs a test** — with what is not checked yet when some cases check a part.

Clicking a test case opens its Quick view, and ← → steps through the point's
cases. The button then reads *Coverage 11/11*: points covered, of those that
need a test.

**Check impact** works this out while it reads the same cases, so a development
request has its coverage right after the upload. It then follows the review
without another check: a rewritten case counts once its update is accepted, a new
one once its draft is accepted too, and one moved to the Trash stops counting. A
point says how many suggestions and drafts still wait for review.

It is a report: it changes no case, link or requirement. Other drafts, and cases
added or edited by hand since, count after *Check again*. That reads only those
cases: a point keeps its answer while the document and its cases stay the same,
so checking twice gives the same result, and the suggestions are left alone.
*Start over* judges everything anew, for when an answer is wrong.

Where the AI is wrong about a point, QA changes its answer: **Link test case**
picks the case that checks it, **Not needed** takes it out of the count, and
**QA should test this** puts back one the AI left to developers. Each says who
decided it and can be
undone. *Check again*, *Start over*, *Check impact* and a new version of the
document keep these answers for every point whose words are still in the
document, and *Check impact* suggests no test case for them. A link ends when
its test case is deleted. A document checked before impact and
coverage were one needs *Check coverage* once.

### Key cases

A project can hold hundreds of cases; the **key cases** are the few to run every
day. On Test Cases each case can be **starred** as key and labelled **Positive**
(it checks that something works) or **Negative** (that something wrong or not
allowed is refused). That label is apart from the test type: a Security case is
one or the other too. Star a row, use **Label** on a selection, or set the label
in the case's form. The **Key cases** switch shows only the starred ones,
**Filters** has *Positive or negative*, and an export follows both.

**Suggest key cases** has Claude label the cases that have no label and pick the
most important in each folder: the main positive path and the costliest negative
one of its important features, at most about one case in eight. QA unticks or
switches any of them, and only then are they saved. It never changes a star or
label a person gave. Test cases Claude drafts are labelled as it writes them, and
QA can change that in the draft; imported or hand-written ones may have no label
until it is run again.

### The IA

The IA (information architecture) is the product as the IA Excel template has
it: Module › Feature › Sub-feature › Sub-feature L2, each with its Change Type,
description, navigation path, steps, next screen, business rules, user role,
priority and open questions. It has its own page, **Requirements › IA**
(`/projects/:id/requirements/ia`), opened from the IA's row under Documents.

- **Generated, never applied unseen.** Claude reads the FRDs (and PRDs as
  background) into a **proposal**: every item marked *New*, *Changed* (changed
  cells tinted) or *Removed*, and the test cases it would flag listed. Untick a
  change to leave it out, edit any cell, then **Apply**. Each applied version is
  kept under *History*; *Download IA Excel* exports it in the template's layout.
  A filled-in template uploaded under Documents is imported as a proposal too.
- **Undoing a document version** the IA was generated from proposes the IA from
  before it; the IA and its requirements follow when you apply that. If the IA
  was edited since, or other documents went in at the same time, it stays as it
  is and the page says that the version was undone.
- **Reorder by dragging.** Drag a row's grip (or use *Move up* / *Move down* in
  its menu) to put a module, feature or sub-feature elsewhere among its
  siblings; the items under it go along. Order is Item ID order, so the
  siblings trade Item IDs. Only items new in the proposal move: an item of the
  applied IA keeps its Item ID, so its requirement and test cases stay with it.
- **Every item gets a Change Type and a priority.** The document's own, or
  Claude's judgement (High for sign-in, money, data and the main flow; Low for
  cosmetic or rare parts); a priority already set is never replaced.
- **Applying writes the requirements.** The IA becomes a document of its own,
  "‹Project› — IA", with one requirement per feature and sub-feature, coded by
  Item ID. A kept item keeps its Item ID, so its requirement and test cases stay
  linked; a changed item flags its cases; a removed or cancelled one retires its
  requirement (it can no longer be drafted) and flags its cases.
- **Test cases follow it, in folders.** On Test Cases a **folder** only
  groups modules, and a module holds the cases, in sub-modules:
  `Authentication` (folder) → `1.1 Login 2FA` (module) → `1.1.2 OTP expiry`
  (sub-module). A draft for an IA requirement goes in its feature's module
  (`1.1 Common OTP rules`) and its sub-feature's sub-module (`1.1.2 OTP
  expiry`), numbered so modules keep the IA's order. A case on the feature
  itself sits in *General*. A module the draft creates goes in the folder
  named after its IA module. The **Folders** column, docked full height
  beside the app's menu rail, shows the folders with their modules inside,
  then the modules in no folder, then each module's sub-modules. Folders (and
  *All test cases*) show "N passed / total" (the passed part in green), modules and sub-modules their count;
  an IA code is shown in grey before the name, and within a folder modules
  named after IA items keep code order. The list's Module column shows the
  module's name alone — its code and sub-module are in the panel, and in the
  cell's tooltip. Clicking a folder opens or
  closes it; clicking a module or sub-module filters the list. Folders are
  never a filter. The column starts about 320px wide, resizes by dragging its
  edge (double-click resets) and collapses to a rail of folder and module
  numbers. Both are remembered in the browser, and the column is hidden below
  desktop width. QA manage it there: **New folder** and **New module**; per
  folder **New module here**, **Rename**, **Move up** / **Move down** (or drag
  it onto another folder to take its place) and **Delete** (its modules stay,
  in no folder); per module **Rename**, **Move to folder…**, **Merge into…** and
  **Delete** (empty modules only — the Trash counts); per sub-module
  **Rename** and **Remove** (its cases go to General). Drag a module onto a
  folder to put it there, and drag cases from the list (a row, or the
  selection it is in) onto a module or sub-module to move them. **Organize by
  IA** at the panel's foot lists what would change, then moves existing cases
  and drafts waiting for review into their IA modules and puts those modules
  in their IA module's folder (made as needed). The IA's modules and folders
  come first, in its order, and modules it leaves empty are removed. TC IDs,
  results and links stay, and cases that verify no current IA item stay where
  they are. Selected cases can also be moved with **Move to…**, and the
  project page's module list can **Merge** a module too. Deleting a module
  there deletes its cases for good.
- **Releases.** A release's FRD can describe the whole product again or only
  what it adds, changes and removes — as a new document or as *Upload new
  version*. *Generate IA* ticks only what the IA has not taken in, and the IA
  keeps everything the new text does not mention. Items the documents leave out
  are proposed *Removed* only when *These documents describe the whole product*
  is ticked. Text the IA was already generated from can only fill empty fields,
  never reword them.
- **Drafting keeps the detail.** The IA's requirements carry only what its rows
  say, so drafting also gets the FRDs it came from — every version an applied IA
  used, newest first, the newer one winning where they disagree — and the PRDs.
- **An FRD the IA came from** is marked *Used for the IA* and cannot be read
  into requirements of its own (that would list them twice); requirements read
  from it earlier can be removed in one click.
- **Test cases from before the IA.** Cases written against an FRD's own
  requirements verify no IA item, so the IA's coverage and *Organize by IA*
  leave them out. **Link to IA** at the foot of the Test Cases panel has
  Claude match each such case to the IA item it tests (a background job, one
  batch of cases per call; a case that fits no item gets none). QA ticks the
  matches to keep, grouped by IA item, and saving only adds links: the case's
  text, TC ID, module, results, script and its other links stay as they are.
  The matches stay to review until saved, and *Find matches again* asks only
  about the cases still unlinked. Then *Organize by IA* can move them into the
  IA's folders, and the FRD's earlier requirements can be removed.
- **Renaming them to IA codes.** Linked cases keep their old TC IDs
  (TC-2FA-B01-S02-05). **Rename to IA codes**, under *Link to IA*, previews
  the ID a case drafted from its IA item would get — TC-1.1.1-01, the first
  numbers no case has, the Trash included — and renames the ones QA keeps.
  Only the ID changes; results, history, scripts and links stay. The old ID
  is kept (*formerly …* on the case page): search, a client's UAT result
  sheet and an Excel re-import still find the case by it.

Documents can be kept in a feature folder (chosen on upload, or *Move to
folder…*); the pencil on a folder's heading renames it — every document in
it moves, and naming it after another folder joins the two. Once any document has one, the Documents tab and the Requirements
tab both list by folder; each folder heading on Requirements sums up its
requirements, coverage, changes in a new version and what the PO has not
verified yet, and *Collapse all* leaves just the folders. The Documents tab can
be sorted by when a document was added or last updated, or by title (DR numbers
in order); within folders, the order applies inside each one.

Coverage (which requirements have tests, and their latest results) is on the
requirements page; each test case lists the requirements it verifies. On the test
case list, the **Source** filter (under More filters) picks out cases from
requirements or from exploring, apart from those written by hand or imported,
and a row's ⋯ → **Quick view** shows the case's text, requirements and latest
result in a side panel, stepping through the page with ← →.

**No document? Explore the app.** *Explore the app* (on the test case list,
for projects with a Web platform and no IA applied yet — explored cases carry
no IA code, so once there is an IA, cases come from it) suggests cases from the application
itself: the runner opens up to five pages — after signing in with an automated
case's script, for pages behind login — and captures each page's outline and a
screenshot; Claude suggests positive, negative, validation and boundary cases
for what is actually there, skipping cases the project already has or has
pending, plus a few observations that are not test cases. Suggestions land in
Review drafts like any other. Like the other AI jobs, it lets you pick the
model (Sonnet by default, Opus, Haiku).

**Stopping AI work.** A queued or running job on the Requirements page has a
**Cancel** button. It stops at once, even mid-answer, and the browser visits
of an exploration stop with it. What it saved before stopping stays: drafts
from earlier batches wait in Review drafts, and requirements from earlier
parts of a document are kept (read the document again for the rest). The job
shows as cancelled, with *Start again*.

**Whose Claude.** AI runs on each person's own Claude Pro/Max subscription —
there is no shared key. Each person connects it once under account menu →
*Claude subscription*, with nothing to install: **Sign in with Claude** opens
Claude's own sign-in page (the server's bridge runs `claude setup-token` for
them), they approve with the account that has the plan, paste back the code
Claude shows, and **Complete connection**. The token stays on the server; it
is checked with one small call before it is saved. Where the bridge cannot do
this (an older bridge image), the dialog falls back to the terminal: one
command installs Claude Code if needed and runs `claude setup-token`, and the
printed `sk-ant-oat01-…` token is pasted back. Either way it is
stored encrypted (AES-256-GCM, key derived from `BETTER_AUTH_SECRET` or
`CLAUDE_TOKEN_SECRET`) and never sent back to the browser. API keys are refused.

**The bridge.** The app speaks the Anthropic Messages API to the `claude-bridge`
container (`scripts/claude-bridge.mjs`, built by `deploy/bridge.Dockerfile` — the
same bridge WePlanner uses), which runs `claude --print` as the caller's token
with all tools disabled. It also answers `/sign-in/start` and `/sign-in/finish`,
running `claude setup-token` under a pseudo-terminal per attempt (its own config
folder, no browser, gone after ten minutes) for the browser sign-in. Rebuild it
after changing the script: `docker compose build claude-bridge && docker
compose up -d claude-bridge`. In dev, `docker compose up -d claude-bridge` publishes it
on `127.0.0.1:8788` and `CLAUDE_BRIDGE_URL` points there; in production it sits
on the internal network with no published port. Because the client is plain
Messages API, moving to an Anthropic API key later is a config change.

**Jobs.** AI work runs in the background inside the app process (the Cloudflare
tunnel cuts requests at 100 s); the page polls and refreshes when a job ends.
One person's jobs run one at a time, since they share that person's usage
limits. Jobs survive a restart, so a deploy does not cost anyone their work:
each is rebuilt from what its row stores, and when the server starts
(`instrumentation.ts`) waiting jobs are queued again in order and running ones
start over — drafting test cases carries on after its last saved batch. A job
interrupted on its second start as well is failed with a "run it again"
message, in case it is what brings the server down.

---

## Automation

Project → **Automation** (`/projects/:id/automation`). Web and API cases can be
automated; iOS and Android come later (they need emulators or devices).

1. **Environments** — per project: a Web base URL, an API base URL, a start
   page (e.g. `/kh/login`, where Claude begins when writing scripts or
   exploring, prefilled in those dialogs) and variables (`vars.USER_EMAIL`). Secret variables are encrypted, never sent
   back to the browser, and only the runner receives them at run time.
   Each environment's card shows only the sites it has (start page after the
   URL) and its variables as one line — how many, secrets with no value, and
   how many other environments have that it lacks — with *Show* to list them.
   *Export* saves all of a project's environments as one JSON file and *Import*
   adds them to any project, e.g. one created again. The file holds plain
   variable values as text. Secret values are included only encrypted, with a
   password chosen on export and asked for on import; without it they come back
   blank, to fill in.
   An environment whose name the project already has is skipped.
2. **Scripts** — on a test case, under *Automation*: the body of one
   Playwright test. `page` (Web) or `request` (API), `expect`, `env` and `vars`
   are in scope. Paths join onto the base URL, so `request.get("/users")` on
   `https://sit.example.com/api/v1` calls `…/api/v1/users`.
3. **Runs** — every automated case, the failing ones, a group of modules
   (e.g. Login + Customer), the cases ticked on the list (*Run selected*), or a
   single case (*Run this case*). *Sign in first with* puts an automated login
   case's script at the start of every Web case, so "create a customer" needs
   no login steps of its own; *Run one at a time, in order* is for cases that
   build on each other's data. Each result comes back with a screenshot, a trace
   (open at trace.playwright.dev) and, on failure, a video. A Web result also
   gets a marked screenshot when there is an element to point at: *Where it
   failed*, boxed in red, or *Where it passed*, the last element the script
   checked that is still on screen, boxed in green.
4. **Draft scripts** — a new or edited script is a *draft* until it passes
   once (or QA marks it verified). A draft's failure is shown on the run but
   not recorded on the case, since the script itself may be what is wrong; a
   draft's pass is recorded and verifies it. Scripts Claude saves after seeing
   them pass start verified.
5. **Failed requests** — every test notes the app's own requests that came
   back with an error or no answer (e.g. `POST /api/auth/login → 429`); the
   run page lists them and Claude reads them when explaining a failure.
6. **Results** — passes and failures are recorded as executions, so the
   dashboard and reports include them; the history marks them *Automated · Run
   #N*. A script that breaks on its own mistake (syntax error, TypeError) is a
   *script error*: it is reported on the run but does not mark the case failed.
   Untick *Record results* to try scripts without touching results.

**The AI writes and explains scripts.** On a test case, *Automation* →
*Write with AI* writes the script against a real environment, not from the steps
alone: the runner opens the start page and returns its outline (Playwright's
aria snapshot — every field and button by role and name); Claude drafts from
the case and that outline; the runner tries the draft as a *script check*
(recorded nowhere, numbered nowhere); on failure Claude sees the error, the
screenshot and the outline of the page where it stopped, and repairs it — up
to three tries. It stops early when it judges the product, not the script, is
wrong (it never weakens an assertion to pass) or when it needs something only
QA has, such as an account or an OTP bypass. QA reviews the result and chooses
*Use this script*; nothing is saved on its own. When it gets stuck — a menu it
misreads, a form it never reached — *Keep trying* takes a hint from QA ("Customer
is a button, not a menu item") and continues from its last script and the page
where it stopped, rather than starting over; on a passing script the same box
(*Improve it*) asks for a change. For many cases at once, select them on the test case
list and choose *Write scripts with AI*: they are written one after
another (they share one subscription), a script that passed can be saved
straight away while anything else waits on its case for review, progress shows
above the list, and *Stop the rest* cancels cases that have not started.
On a run, *Ask AI why* (or
*Explain failures*) sorts each failure into product bug, script problem,
environment or unclear, with a corrected script to apply or a bug report to
copy. Claude is told variable names, never their values.

**Model.** *Write with AI* (and *Rewrite with AI*) takes the model: Sonnet
(default), Opus or Haiku. *Keep trying* reuses it. Rules, field names or
messages the steps leave out go in *Anything the steps leave out*.

**Taking scripts elsewhere.** Scripts live in the database, one per case. A
case's *Download .spec.ts* gives a single runnable Playwright file; *Download
scripts* (selected cases) and *Download all scripts* (Automation) give a
Playwright project as a .zip — one file per case under
`tests/<module>/<sub-module>/`, with `playwright.config.ts`, `package.json`
and a `.env.example` filled from the first environment. Secret values are
never exported, and edits made to the files do not come back to the platform.

**The runner** (`apps/runner`) is a separate container built on the Playwright
image. It holds no database credentials: it claims queued runs from
`/api/runner/*` with a shared `RUNNER_TOKEN`, runs them, and posts results
back. A script that does not load is set aside so it cannot stop the rest of
the run. Runs can be cancelled mid-way; a runner that stops responding has its
run marked *Error* after 90 seconds.

```bash
# dev — app on the host (npm run dev), runner in Docker
echo 'RUNNER_TOKEN="dev-runner-token"' >> apps/web/.env      # then restart npm run dev
docker compose --profile automation up -d runner

# production — add RUNNER_TOKEN to .env.production (any long random string), then
docker compose -f docker-compose.prod.yml --env-file .env.production up -d app
docker compose -f docker-compose.prod.yml --env-file .env.production --profile automation up -d --build runner
```

**Watch live.** *New run*, *Run this case* and *Write with AI* have a
*Watch live* option: the run page then shows what each Web test's browser
shows, a few frames a second (Chrome's screencast, relayed by the app and kept
in memory only), with an optional slow motion of 0.5 s or 1.2 s between
actions so a person can follow. Off, runs stay in the background. Test
processes never receive `RUNNER_TOKEN`; a watched run gets its own token,
good only for posting that run's frames.

**A real browser window (developers).** On your own Mac, run the runner
outside Docker with `HEADED=1` and Chrome opens on your screen:

```bash
docker compose --profile automation stop runner        # so it does not take the run first
cd apps/runner && npx playwright install chromium       # once
APP_URL=http://localhost:3001 RUNNER_TOKEN=dev-runner-token HEADED=1 node src/index.ts
```

This only helps whoever sits at the machine running the runner; for everyone
else, use *Watch live*.

Inside the runner container `localhost` is the container: a script aimed at
something on the same machine must use `host.docker.internal`. The image is
large (~3.6 GB, mostly browsers); its tag must match `@playwright/test` in
`apps/runner/package.json`.

---

## KHQR checker

**QR check** in the menu (`/qr-checker`) tells whether a QR image is a valid
KHQR, and if not, why. Drop, choose or paste a PNG, JPG or WebP (max 10 MB). It
is read in the browser and never uploaded, stored or logged: a payload is
payment data. The decoder (`zxing-wasm`) and the Khmer font are served by the
app, not a CDN.

- Checks run on the QR's **raw bytes** (`utils/khqr.ts`, a pure function), since
  a hidden UTF-8 BOM before the payload looks the same as text but makes banking
  apps refuse the QR. They cover the BOM, `000201`, UTF-8, TLV structure
  (lengths count characters, not bytes), required tags, CRC, currency, amount
  and expiry.
- A QR that cannot be read is tried again at 2×, 3× and 4× (`utils/qr-decode.ts`).
- The result shows the QR drawn again from the same bytes, a BOM included, to
  scan with a real banking app.
- It checks the format only, not that the account exists or a bank will accept
  the payment.

---

## Project structure

```
apps/web/
  app/                 # routes + API
  components/          # shadcn/ui + layout/shared
  features/            # feature UI
  lib/                 # auth, prisma, permissions (app-specific)
  services/            # domain services (server-only)
  types/               # Prisma-shaped view models (+ re-exports from dto)
  prisma/
  utils/
packages/dto/
  src/enums.ts         # role / status values (shared)
  src/schemas.ts       # Zod request + query DTOs
  src/types.ts         # pure response DTOs (stats, import, ApiResult)
deploy/                # production host scripts
```

The rule that keeps this scalable: **route handlers and pages never touch
`prisma` directly.** They call a service in `services/`, which owns the queries
and the business rules. Services throw `HttpError`; `route()` in
[`apps/web/lib/api.ts`](apps/web/lib/api.ts) turns anything thrown into the right status code.

Shared **request/response contracts** belong in `@wetestcase/dto` so a second app
or client can depend on them without importing Next.js or Prisma.

---

## Design decisions worth knowing

**`TestCase.status` is denormalized.** The latest outcome is copied onto the test
case so the list can filter/sort by status and the dashboard can aggregate with a
single `groupBy`. It is written in the same transaction as the history row, and
only by `recordExecution` in
[`services/execution.service.ts`](services/execution.service.ts) — that is the
one place allowed to touch it.

**`TestCase.projectId` is denormalized too.** TC IDs are unique per *project*,
not per module, and every list and report query is project-scoped. Carrying the
id directly makes the unique constraint expressible and the queries cheap.

**Execution history is append-only.** Recording a result never updates a previous
row, because that history is the audit trail developers rely on.

**Screenshots are not in `/public`.** They are written under `UPLOAD_DIR` and
served through `/api/attachments/:id/file`, which requires a session. Uploads are
validated by magic number, not by the browser-supplied MIME type, and stored
under a generated UUID filename.

**`middleware.ts` is not authorization.** It only checks that a session cookie
exists, to keep the edge cheap. Every page re-validates via
`requireUser`/`requireRole`, and every API route via `route()`. `/api/*` is
excluded from the matcher so an unauthenticated fetch gets a JSON 401 instead of
an HTML redirect.

**`User.role` is a `String`, not a Prisma enum.** The Better Auth adapter writes
it through its generic additional-fields mechanism, which round-trips scalars
reliably. It is validated by `roleSchema` in
[`lib/validations.ts`](lib/validations.ts) at every entry point.

**Users are created through Better Auth's sign-up API**, never by inserting an
`Account` row — that is the only way the password hash matches what login
verifies. This applies to the admin "Add user" flow and the seed script alike.

**TC IDs sort naturally.** `TestCase.tcId` carries an ICU collation with
numeric ordering (`natural_sort`), so `TC-2` comes before `TC-10` in every
`ORDER BY` — lists, Previous/Next, reports — without zero-padding. The
collation needs a Postgres built with ICU (`postgres:16-alpine` is).

**List state lives in the URL.** Filters, sort and pagination are query params, so
the server component refetches, and a filtered view is shareable and survives a
reload.

---

## Scripts

```bash
npm run dev          # dev server
npm run build        # prisma generate + next build (standalone)
npm run start        # serve the production build
npm run start:prod   # migrate then serve (bare-metal host)
npm run typecheck    # tsc --noEmit
npm run lint         # next lint
npm test             # unit tests (no database)
npm run test:db      # service tests against TEST_DATABASE_URL
npm run db:migrate   # create/apply a migration
npm run db:push      # push the schema without a migration
npm run db:seed      # demo data
npm run db:studio    # Prisma Studio
npm run docker:stack:up   # manual rebuild/restart app only (does not touch tunnel)
npm run tunnel:free       # free Cloudflare URL — leave this terminal running
```

### Tests

Vitest, in two layers, both run by CI before a deploy:

- **Unit** — `*.test.ts` next to the code: header matching, priority and type
  parsing, the import parser, requirement matching, stats, permissions.
- **Database** — `*.db.test.ts`: services against a real Postgres, because what
  they guarantee lives there — re-importing never overwrites results, execution
  history and the denormalized status agree, TC IDs sort naturally.

The database tests empty every table before each test, so they use their own
database, `TEST_DATABASE_URL` in `apps/web/.env`, and refuse one whose name
does not end in `_test`:

```bash
docker compose exec postgres createdb -U postgres wetestcase_test   # once
npm run test:db      # applies migrations to it, then runs
```

Mac mini: push to `main` deploys via GitHub Actions. Manual helpers remain
`npm run docker:stack:up`, `npm run tunnel:free`, `./deploy/scripts/backup-db.sh`
— see [deploy/README.md](deploy/README.md).

---

## Known limitations

- **Attachments are stored on the local filesystem.** Fine for a single server;
  on an ephemeral or multi-instance host, point `UPLOAD_DIR` at a mounted volume
  or swap `services/attachment.service.ts` for object storage. The attachment
  row is the source of truth, so a missing file returns 404 rather than crashing.
- **No email transport.** Email verification and password reset are disabled;
  an Admin creates or approves accounts and sets passwords.
- **Import is capped** at 5,000 data rows and 10 MB per file.

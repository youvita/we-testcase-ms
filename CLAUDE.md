# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

WeTestCase: test case management that replaces Excel-based test runs. QA imports spreadsheets or has Claude draft cases from PRD/FRD documents, executes them manually or through Playwright automation, and developers get a read-only view. It is not a bug tracker. `README.md` describes the product behavior in detail. Read it before you change a feature it covers.

## Layout

npm workspaces monorepo. Run all scripts from the repo root.

- `apps/web`: Next.js 15 (App Router) + React 19. It holds the UI, the API routes, the services and Prisma (`apps/web/prisma/schema.prisma`, committed migrations in `prisma/migrations`).
- `apps/runner`: a separate Playwright container (Node ≥23.6, runs `src/index.ts` directly). It has **no database access**: it claims queued runs from `/api/runner/*` with `RUNNER_TOKEN` and posts results back.
- `packages/dto` (`@wetestcase/dto`): shared Zod request schemas, enums and pure response types. It must not import Next.js or Prisma. `apps/web` re-exports parts of it through `@/lib/validations`, `@/lib/constants` and `@/types`.
- `scripts/claude-bridge.mjs`: a Messages-API-compatible bridge that runs `claude --print` with the caller's own subscription token. All AI calls go through it (`CLAUDE_BRIDGE_URL`). There is no shared API key.

## Commands

```bash
npm install
docker compose up -d                 # Postgres on host port 5434 (+ claude-bridge on 127.0.0.1:8788)
npm run db:generate                  # Prisma client
npm run db:migrate                   # prisma migrate dev; db:deploy applies only
npm run db:seed                      # demo data: admin@/po@/qa@/dev@example.com, Password123!
npm run dev                          # http://localhost:3000

npm run typecheck                    # dto + web + runner
npm run lint                         # next lint (web)
npm test                             # unit tests: *.test.ts, no DB
npm run test:db                      # *.db.test.ts against TEST_DATABASE_URL
```

Single test (from `apps/web`):

```bash
npx vitest run --project unit utils/stats.test.ts
npx vitest run --project db services/execution.service.db.test.ts -t "records"
```

DB tests truncate every table. `test/test-database-url.ts` refuses any database whose name doesn't end in `_test` (unless `CI=true`). Global setup runs `prisma migrate deploy` against it, and the files run serially in a single fork. CI (`.github/workflows/ci-cd.yml`) runs typecheck → lint → unit → db tests on Postgres 16. Pushing to `main` deploys to the self-hosted Mac mini.

Automation runner in dev: `docker compose --profile automation up -d runner` (needs `RUNNER_TOKEN` in `apps/web/.env`).

## Architecture rules

- **Route handlers and pages never touch `prisma` directly.** They call a service in `apps/web/services/`, which owns the queries and the business rules. Every API route is wrapped in `route({ roles }, handler)` from `lib/api.ts`. It authenticates, checks roles and turns thrown `HttpError` / Zod / Prisma errors into the `{ ok, data | error, fieldErrors }` envelope (`ok()`, `fail()`, `notFound()`, `forbidden()`, `conflict()`…). Handlers also call `assert*Access` from `lib/project-access.ts` for project-scoped resources and parse bodies with DTO schemas.
- **Permissions live in `lib/permissions.ts`.** Roles are Admin, PO, QA and Developer (read-only, but may comment); routes use its `EDITOR_ROLES`, `PO_ROLES` and `ALL_ROLES`. Don't compare role strings inline. `User.role` is a `String` validated by `roleSchema`, and users are created only through Better Auth. A sign-up is `pendingApproval` and inactive until an Admin approves it.
- **`middleware.ts` only checks that a session cookie exists.** Pages re-check with `requireUser`/`requireRole`, and API routes are checked by `route()`.
- **`TestCase.status` is denormalized** and written only by `recordExecution` in `services/execution.service.ts`, in the same transaction as the history row. Execution history is append-only. `TestCase.projectId` is denormalized as well (TC IDs are unique per project).
- **TC IDs use the `natural_sort` ICU collation** (TC-2 < TC-10). Postgres must be built with ICU, which `postgres:16-alpine` is.
- **AI work runs as background jobs inside the app process** (`services/ai-job.service.ts`), because the Cloudflare tunnel cuts requests at 100 s. Routes return 202 with a job, and the page polls. A person's jobs run one at a time. On startup, `instrumentation.ts` → `job-resume.service.ts` rebuilds jobs from their stored rows, so a job's state must be fully recoverable from its DB row. Jobs can be cancelled mid-answer.
- **Nothing the AI writes is saved without human review.** Drafts go to Review drafts, and script results wait for *Use this script*. Claude receives environment variable names, never their values. Secret variables and Claude tokens are encrypted (`lib/secret-box.ts`) and never sent back to the browser. The one exception is an environments export, which carries secret variables encrypted with a password the person chooses (`lib/password-box.ts`).
- **Uploads** go under `UPLOAD_DIR`, never `/public`. They are served via `/api/attachments/:id/file` (session required) and validated by magic number.
- **List state (filters, sort, pagination) lives in URL query params.** Server components refetch from them.
- UI: feature components in `apps/web/features/<feature>/components`, shadcn/ui primitives in `components/ui`, Tailwind v3. TypeScript is `strict` with `noUncheckedIndexedAccess`.
- **Every data table gets resizable, movable columns by default, unasked.** Use `useColumnLayout` from `components/shared/column-layout.tsx`: a `ColumnDef[]` with one `fill` column, `{...layout.tableProps}` on `<Table>`, `layout.colgroup` first, `layout.head(...)` for the headers with `layout.headRowClassName` on their row, `layout.cell(...)` on the body cells, `leading`/`trailing` widths for checkbox, chevron or action columns, a unique `wtc:<name>-layout` storage key, and a `<ResetColumnsButton>`. A long list also gets `SCROLL_BOX` and a `STICKY_HEADER`. `project-list.tsx` and `ai-job-history.tsx` are short examples.

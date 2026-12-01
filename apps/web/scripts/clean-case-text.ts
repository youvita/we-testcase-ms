/**
 * One-off: save test case text the way every screen already shows it —
 * "vars.LOGIN_ID" as "Login ID", "(confirm with PO)" markers moved into the
 * open questions — so the edit form is clean too. See
 * services/clean-case-text.service.ts.
 *
 *   npx tsx scripts/clean-case-text.ts           # show what would change
 *   npx tsx scripts/clean-case-text.ts --apply   # change it
 *
 * Run from apps/web with the app's environment (DATABASE_URL).
 */
import { prisma } from "@/lib/prisma";
import { cleanStoredCaseText } from "@/services/clean-case-text.service";

async function main() {
  const apply = process.argv.includes("--apply");
  const result = await cleanStoredCaseText({ apply });

  console.log(apply ? "Cleaned:" : "Would clean (nothing changed yet; add --apply):");
  console.log(`  ${result.cases} test case(s), ${result.casesWithQuestions} of them with open questions moved out of the text`);
  console.log(`  ${result.drafts} draft(s) waiting for review`);
  for (const example of result.examples) {
    console.log(`\n  ${example.kind} ${example.label} · ${example.field}`);
    console.log(`    before: ${example.before.replace(/\n/g, "\n            ")}`);
    console.log(`    after:  ${example.after.replace(/\n/g, "\n            ")}`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

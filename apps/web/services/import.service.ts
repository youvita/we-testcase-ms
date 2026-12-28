import * as XLSX from "xlsx";
import type { Platform } from "@prisma/client";

import { includingTrash, prisma } from "@/lib/prisma";
import { formerIdForms } from "@/utils/former-tc-ids";
import { badRequest } from "@/lib/api";
import {
  PLATFORMS,
  PLATFORM_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  TEST_TYPES,
  TEST_TYPE_LABELS,
} from "@/lib/constants";
import { CASE_POLARITIES, CASE_POLARITY_LABELS } from "@wetestcase/dto";
import type { ImportPreview, ImportRowError, ImportSummary } from "@/types";
import {
  cellToString,
  isRowEmpty,
  mapHeaders,
  isApiTestTypeLabel,
  parsePlatform,
  parsePriority,
  parsePolarity,
  parseTestType,
  type CanonicalField,
} from "@/utils/excel";

import {
  withHiddenSheets,
  withListValidations,
  withSheetStyles,
} from "@/utils/xlsx-format";

import { assertProjectExists } from "./project.service";

/** Hidden sheet backing the Module dropdown in the template. */
const MODULE_LIST_SHEET = "Lists";

/** Rows past this point are rejected outright to keep a request bounded. */
const MAX_ROWS = 5000;

export type ImportMode = "skip" | "update";

/**
 * Where each row lands and which platforms the project gains.
 *
 * A blank platform cell means the project's first platform. A platform the
 * project has not enabled is added to it — as a missing module is created —
 * because the sheet is QA's own statement of what they test; rejecting those
 * rows would only send them to project settings and back.
 */
function resolvePlatforms(rows: ParsedRow[], projectPlatforms: Platform[]) {
  const fallback = projectPlatforms[0] ?? "WEB";
  const used = new Set(rows.map((row) => row.platform ?? fallback));
  const added = PLATFORMS.filter(
    (platform) => used.has(platform) && !projectPlatforms.includes(platform),
  );
  const all = PLATFORMS.filter(
    (platform) => used.has(platform) || projectPlatforms.includes(platform),
  );
  return { fallback, added, all };
}

/**
 * The project's cases with these TC IDs, keyed by lower-cased ID.
 *
 * TC IDs are unique per project regardless of case, as they are within one
 * file: "tc-1" in a sheet is the case already stored as "TC-1". When older
 * data holds both spellings, the exact one wins.
 *
 * Cases in the Trash count: their IDs are still taken. Overwriting one brings
 * it back, since the sheet says the case exists.
 */
async function findExistingTcIds(
  projectId: string,
  tcIds: string[],
): Promise<Map<string, { id: string; trashed: boolean }>> {
  const found = await prisma.testCase.findMany({
    where: {
      projectId,
      OR: [{ tcId: { in: tcIds, mode: "insensitive" } }, { formerTcIds: { hasSome: formerIdForms(tcIds) } }],
      ...includingTrash,
    },
    select: { id: true, tcId: true, formerTcIds: true, deletedAt: true },
  });
  const exact = new Set(tcIds);
  const byKey = new Map<string, { id: string; trashed: boolean }>();
  for (const testCase of found) {
    const key = testCase.tcId.toLowerCase();
    if (!byKey.has(key) || exact.has(testCase.tcId)) {
      byKey.set(key, { id: testCase.id, trashed: testCase.deletedAt !== null });
    }
  }
  // A sheet from before "Rename to IA codes" names a case by its former ID.
  // Its current ID wins when another case has that ID now.
  for (const testCase of found) {
    for (const former of testCase.formerTcIds) {
      const key = former.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, { id: testCase.id, trashed: testCase.deletedAt !== null });
    }
  }
  return byKey;
}

type ParsedRow = {
  /** 1-based row number in the sheet, header included, for error reporting. */
  row: number;
  tcId: string;
  module: string;
  /** Null when the sheet has no Sub-module column: an update keeps the case's own. */
  subModule: string | null;
  title: string;
  preconditions: string;
  steps: string;
  expectedResult: string;
  testType: ReturnType<typeof parseTestType>;
  /** Null when the sheet does not say: an update keeps the case's own. */
  polarity: ReturnType<typeof parsePolarity>;
  priority: ReturnType<typeof parsePriority>;
  platform: ReturnType<typeof parsePlatform>;
  /**
   * The sheet has no Platform column (an exported results report, say): an
   * update keeps the case's own platform instead of the project's first.
   */
  keepPlatform: boolean;
};

/**
 * Parse an uploaded workbook into rows, without touching the database.
 *
 * Split out from `importTestCases` so it can back a "preview before import"
 * step later without duplicating the parsing rules.
 */
export function parseWorkbook(buffer: Buffer): {
  sheetName: string;
  rows: ParsedRow[];
  errors: ImportRowError[];
  skippedEmpty: number;
  rowsRead: number;
  mappedColumns: Record<string, string>;
  unmappedColumns: string[];
} {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
  } catch {
    throw badRequest(
      "That file could not be read as a spreadsheet. Save it as .xlsx and try again.",
    );
  }

  if (workbook.SheetNames.length === 0) throw badRequest("The workbook has no sheets");

  // Workbooks often carry extra sheets (an "Info"/instructions tab, a hidden
  // dropdown-source sheet, a results report's Summary) alongside the actual
  // data. Scan every sheet and prefer the one whose header row maps a title
  // column and the most columns besides — a Summary's lone "Description"
  // heading must not beat a real case list — instead of assuming the data
  // lives on SheetNames[0]. Ties go to the earlier sheet.
  let sheetName: string | null = null;
  let matrix: unknown[][] = [];
  let headerIndex = -1;
  let headerInfo: ReturnType<typeof mapHeaders> | null = null;
  let bestScore = 0;

  let fallback: {
    sheetName: string;
    matrix: unknown[][];
    headerIndex: number;
    headerInfo: ReturnType<typeof mapHeaders>;
  } | null = null;

  for (const candidateSheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[candidateSheetName];
    if (!sheet) continue;

    // header:1 gives raw rows so we can locate the header row ourselves — many
    // real templates carry a title/logo row above the actual headings.
    const candidateMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      blankrows: false,
      defval: "",
      raw: false,
    });

    // Find the first row that maps at least a TC ID or a title — that's the header.
    for (let i = 0; i < Math.min(candidateMatrix.length, 20); i += 1) {
      const candidateRow = (candidateMatrix[i] ?? []).map((c) => cellToString(c));
      if (candidateRow.every((c) => c === "")) continue;

      const info = mapHeaders(candidateRow);
      if (info.mapping.tcId !== undefined || info.mapping.title !== undefined) {
        if (info.mapping.title !== undefined && Object.keys(info.mapping).length > bestScore) {
          bestScore = Object.keys(info.mapping).length;
          sheetName = candidateSheetName;
          matrix = candidateMatrix;
          headerIndex = i;
          headerInfo = info;
        } else if (!fallback) {
          fallback = { sheetName: candidateSheetName, matrix: candidateMatrix, headerIndex: i, headerInfo: info };
        }
        break;
      }
    }
  }

  if (!headerInfo && fallback) {
    ({ sheetName, matrix, headerIndex, headerInfo } = fallback);
  }

  if (!sheetName || headerIndex === -1 || !headerInfo) {
    throw badRequest(
      "Could not find a header row. The sheet needs a column for the test case ID or the test case description.",
    );
  }

  const { mapping, mappedColumns, unmappedColumns } = headerInfo;
  if (mapping.title === undefined) {
    throw badRequest(
      'No test case description column was found. Add a column named "Test Case" or "Description".',
    );
  }

  const dataRows = matrix.slice(headerIndex + 1);
  if (dataRows.length > MAX_ROWS) {
    throw badRequest(
      `That sheet has ${dataRows.length} rows, above the ${MAX_ROWS}-row limit. Split it into smaller files.`,
    );
  }

  const read = (cells: unknown[], field: CanonicalField): string => {
    const index = mapping[field];
    if (index === undefined) return "";
    return cellToString(cells[index]);
  };

  const rows: ParsedRow[] = [];
  const errors: ImportRowError[] = [];
  let skippedEmpty = 0;
  let autoIdCounter = 0;
  // Under an "Abnormal Test Case" section row, cases are negative ones,
  // unless their own row says otherwise.
  let abnormal = false;

  dataRows.forEach((cells, offset) => {
    // +2 converts to a spreadsheet row number: +1 for zero-index, +1 for header.
    const rowNumber = headerIndex + offset + 2;
    const row = cells ?? [];

    const filled = row.map((cell) => cellToString(cell)).filter(Boolean);
    if (filled.length === 1 && !read(row, "tcId")) {
      if (/\b(abnormal|negative)\b/i.test(filled[0]!)) abnormal = true;
      else if (/\b(normal|positive)\b/i.test(filled[0]!)) abnormal = false;
    }

    const relevant = Object.values(mapping)
      .filter((i): i is number => i !== undefined)
      .map((i) => row[i]);

    if (isRowEmpty(relevant)) {
      skippedEmpty += 1;
      return;
    }
    // The heading row again, as a sheet repeats it above a second section.
    const header = matrix[headerIndex] ?? [];
    if (
      Object.values(mapping).every(
        (i) => i === undefined || cellToString(row[i]) === "" || cellToString(row[i]) === cellToString(header[i]),
      )
    ) {
      skippedEmpty += 1;
      return;
    }

    const title = read(row, "title");
    if (!title) {
      errors.push({
        row: rowNumber,
        tcId: read(row, "tcId") || null,
        reason: "No test case description — row skipped",
      });
      return;
    }

    let tcId = read(row, "tcId");
    if (!tcId) {
      // A row with content but no ID still deserves to be imported; give it a
      // stable generated ID and tell the user in the summary.
      autoIdCounter += 1;
      tcId = `ROW-${rowNumber}`;
      errors.push({
        row: rowNumber,
        tcId,
        reason: `No TC ID in the sheet — imported as "${tcId}"`,
      });
    }

    rows.push({
      row: rowNumber,
      tcId,
      module: read(row, "module") || "Unassigned",
      subModule: mapping.subModule === undefined ? null : read(row, "subModule"),
      title,
      preconditions: read(row, "preconditions"),
      steps: read(row, "steps"),
      expectedResult: read(row, "expectedResult"),
      testType: parseTestType(read(row, "testType")),
      polarity:
        parsePolarity(read(row, "polarity")) ??
        parsePolarity(read(row, "testType")) ??
        (abnormal ? "NEGATIVE" : null),
      priority: parsePriority(read(row, "priority")),
      // A sheet from before API was a platform says so in Test Type.
      platform:
        parsePlatform(read(row, "platform")) ??
        (isApiTestTypeLabel(read(row, "testType")) ? "API" : null),
      keepPlatform: mapping.platform === undefined,
    });
  });

  return {
    sheetName,
    rows,
    errors,
    skippedEmpty,
    rowsRead: dataRows.length,
    mappedColumns,
    unmappedColumns,
  };
}

/**
 * Import parsed rows into a project.
 *
 * - Empty rows are skipped.
 * - A TC ID repeated *within the file* keeps its first occurrence.
 * - A TC ID that already exists *in the project* is either skipped or updated,
 *   per `mode`. Updating never touches execution history or the case status.
 * - Modules referenced by name are created on demand.
 *
 * The whole import runs in one transaction, so a failure leaves no partial data.
 */
export async function importTestCases(
  projectId: string,
  file: { buffer: Buffer; fileName: string },
  mode: ImportMode = "skip",
  /** Who imported it: recorded on the cases it adds. */
  createdById: string | null = null,
): Promise<ImportSummary> {
  await assertProjectExists(projectId);
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { platforms: true },
  });

  const parsed = parseWorkbook(file.buffer);
  const errors = [...parsed.errors];

  // Collapse duplicates inside the file, first occurrence wins.
  const seen = new Map<string, ParsedRow>();
  let duplicatesInFile = 0;
  for (const row of parsed.rows) {
    const key = row.tcId.toLowerCase();
    if (seen.has(key)) {
      duplicatesInFile += 1;
      errors.push({
        row: row.row,
        tcId: row.tcId,
        reason: `Duplicate TC ID "${row.tcId}" in the file — first occurrence kept`,
      });
      continue;
    }
    seen.set(key, row);
  }

  const rows = [...seen.values()];

  const existingByTcId = await findExistingTcIds(
    projectId,
    rows.map((r) => r.tcId),
  );

  const modulesCreated: string[] = [];
  let created = 0;
  let updated = 0;
  const platforms = resolvePlatforms(rows, project.platforms);

  await prisma.$transaction(async (tx) => {
    if (platforms.added.length > 0) {
      await tx.project.update({
        where: { id: projectId },
        data: { platforms: platforms.all },
      });
    }

    // Resolve every distinct module name up front.
    const moduleNames = [...new Set(rows.map((r) => r.module))];
    const moduleIdByName = new Map<string, string>();

    const startPosition = await tx.module.count({ where: { projectId } });

    for (const [index, name] of moduleNames.entries()) {
      const found = await tx.module.findUnique({
        where: { projectId_name: { projectId, name } },
        select: { id: true },
      });

      if (found) {
        moduleIdByName.set(name, found.id);
        continue;
      }

      const madeModule = await tx.module.create({
        data: { projectId, name, position: startPosition + index },
        select: { id: true },
      });
      moduleIdByName.set(name, madeModule.id);
      modulesCreated.push(name);
    }

    for (const row of rows) {
      const moduleId = moduleIdByName.get(row.module);
      if (!moduleId) continue; // unreachable; keeps the type narrow

      const existing = existingByTcId.get(row.tcId.toLowerCase());

      if (existing) {
        if (mode === "skip") {
          errors.push({
            row: row.row,
            tcId: row.tcId,
            reason: existing.trashed
              ? `TC ID "${row.tcId}" belongs to a test case in the Trash — skipped`
              : `TC ID "${row.tcId}" already exists in this project — skipped`,
          });
          continue;
        }

        // Deliberately does not write `status` or `lastExecutedAt`: re-importing
        // a sheet must never wipe recorded results.
        await tx.testCase.update({
          where: { id: existing.id, ...includingTrash },
          data: {
            // Out of the Trash, if it was there: the sheet says it exists.
            deletedAt: null,
            deletedById: null,
            moduleId,
            ...(row.subModule === null ? {} : { subModule: row.subModule || null }),
            title: row.title,
            preconditions: row.preconditions || null,
            steps: row.steps || null,
            expectedResult: row.expectedResult || null,
            testType: row.testType,
            ...(row.polarity ? { polarity: row.polarity } : {}),
            priority: row.priority,
            ...(row.platform === null && row.keepPlatform
              ? {}
              : { platform: row.platform ?? platforms.fallback }),
          },
        });
        updated += 1;
        continue;
      }

      await tx.testCase.create({
        data: {
          projectId,
          moduleId,
          subModule: row.subModule || null,
          tcId: row.tcId,
          title: row.title,
          preconditions: row.preconditions || null,
          steps: row.steps || null,
          expectedResult: row.expectedResult || null,
          testType: row.testType,
          polarity: row.polarity,
          priority: row.priority,
          platform: row.platform ?? platforms.fallback,
          origin: "IMPORT",
          createdById,
        },
      });
      created += 1;
    }
  });

  return {
    fileName: file.fileName,
    sheetName: parsed.sheetName,
    rowsRead: parsed.rowsRead,
    created,
    updated,
    skippedEmpty: parsed.skippedEmpty,
    duplicatesInFile,
    modulesCreated,
    platformsAdded: platforms.added,
    errors: errors.sort((a, b) => a.row - b.row),
    mappedColumns: parsed.mappedColumns,
    unmappedColumns: parsed.unmappedColumns,
  };
}

/**
 * Style indices appended to SheetJS's default `cellXfs` (index 0).
 * Community SheetJS does not write cell styles, so these are spliced in after
 * `XLSX.write` the same way dropdown validations are.
 */
/**
 * Coarse throughput used only for the "estimated time" line in the preview.
 *
 * Each row costs a lookup plus a write inside one transaction; this is the
 * observed order of magnitude, not a measurement of the user's machine, so the
 * figure is always presented as an approximation.
 */
const IMPORT_ROWS_PER_SECOND = 60;

/**
 * Parse an upload and report what importing it would do, without writing.
 *
 * Runs the same `parseWorkbook` the real import uses and checks TC IDs against
 * the project, so the counts shown before the click are the counts that happen
 * after it — no second set of rules to drift out of step.
 */
export async function previewImport(
  projectId: string,
  file: { buffer: Buffer; fileName: string },
): Promise<ImportPreview> {
  await assertProjectExists(projectId);

  const parsed = parseWorkbook(file.buffer);

  // Collapse duplicates inside the file exactly as the import does.
  const byTcId = new Map<string, ParsedRow>();
  let duplicatesInFile = 0;
  for (const row of parsed.rows) {
    const key = row.tcId.toLowerCase();
    if (byTcId.has(key)) {
      duplicatesInFile += 1;
      continue;
    }
    byTcId.set(key, row);
  }
  const rows = [...byTcId.values()];

  const [existing, projectModules, project] = await Promise.all([
    findExistingTcIds(
      projectId,
      rows.map((row) => row.tcId),
    ),
    prisma.module.findMany({ where: { projectId }, select: { name: true } }),
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { platforms: true },
    }),
  ]);

  const known = new Set(projectModules.map((mod) => mod.name));
  const moduleNames = [...new Set(rows.map((row) => row.module))];

  const duplicates = rows.filter((row) =>
    existing.has(row.tcId.toLowerCase()),
  ).length;

  return {
    fileName: file.fileName,
    sheetName: parsed.sheetName,
    rowsRead: parsed.rowsRead,
    testCases: rows.length,
    modules: moduleNames.length,
    newModules: moduleNames.filter((name) => !known.has(name)).length,
    platformsAdded: resolvePlatforms(rows, project.platforms).added,
    duplicates,
    duplicatesInFile,
    newCases: rows.length - duplicates,
    skippedEmpty: parsed.skippedEmpty,
    warnings: parsed.errors.length,
    unmappedColumns: parsed.unmappedColumns,
    estimatedSeconds: Math.max(
      1,
      Math.ceil(rows.length / IMPORT_ROWS_PER_SECOND),
    ),
  };
}

/** A downloadable template matching the documented column layout. */
export function buildImportTemplate(options?: {
  /** Existing project module names for the Module column dropdown. */
  modules?: string[];
}): Buffer {
  const headers = [
    "TC ID",
    "Module",
    "Sub-module",
    "Test Case",
    "Preconditions",
    "Steps",
    "Expected Result",
    "Test Type",
    "Pos / Neg",
    "Priority",
    "Platform",
  ];

  const rows = [
    headers,
    [
      "TC-LOGIN-001",
      "Login",
      "Sign in",
      "Sign in with valid credentials",
      "An active user account exists.",
      "1. Open the login page\n2. Enter email and password\n3. Click Sign in",
      "The user reaches the dashboard.",
      "Functional",
      "Positive",
      "High",
      "Web",
    ],
    [
      "TC-LOGIN-002",
      "Login",
      "Sign in",
      "Reject an incorrect password",
      "An active user account exists.",
      "1. Enter a wrong password\n2. Submit",
      "An invalid-credentials message is shown.",
      "Functional",
      "Negative",
      "Medium",
      "Android",
    ],
  ];

  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!cols"] = [
    { wch: 16 },
    { wch: 14 },
    { wch: 14 },
    { wch: 40 },
    { wch: 30 },
    { wch: 44 },
    { wch: 36 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Test Cases");

  // Prefer project modules; fall back to the sample "Login" so the dropdown
  // still appears when the project has none yet. Import can still create new
  // module names typed by hand (warning-style validation).
  const moduleNames = [
    ...new Set(
      (options?.modules?.length ? options.modules : ["Login"])
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];

  const listsSheet = XLSX.utils.aoa_to_sheet(
    moduleNames.map((name) => [name]),
  );
  XLSX.utils.book_append_sheet(workbook, listsSheet, MODULE_LIST_SHEET);

  const buffer = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  }) as Buffer;

  const styled = withSheetStyles(buffer);
  const withListsHidden = withHiddenSheets(styled, [MODULE_LIST_SHEET]);

  const moduleCol = XLSX.utils.encode_col(headers.indexOf("Module"));
  const moduleRange = `${MODULE_LIST_SHEET}!$A$1:$A$${moduleNames.length}`;

  return withListValidations(withListsHidden, [
    {
      column: moduleCol,
      range: moduleRange,
      errorTitle: "Unknown module",
      error:
        "Pick a module from the list, or type a new name — import will create it if needed.",
    },
    {
      column: XLSX.utils.encode_col(headers.indexOf("Test Type")),
      values: TEST_TYPES.map((type) => TEST_TYPE_LABELS[type]),
      errorTitle: "Unknown test type",
      error:
        "Pick a value from the list, or keep yours — the import maps common spellings and falls back to Functional.",
    },
    {
      column: XLSX.utils.encode_col(headers.indexOf("Pos / Neg")),
      values: CASE_POLARITIES.map((polarity) => CASE_POLARITY_LABELS[polarity]),
      errorTitle: "Positive or negative",
      error: "Pick Positive or Negative, or leave it blank.",
    },
    {
      column: XLSX.utils.encode_col(headers.indexOf("Priority")),
      values: PRIORITIES.map((priority) => PRIORITY_LABELS[priority]),
      errorTitle: "Unknown priority",
      error:
        "Pick a value from the list, or keep yours — the import maps common spellings and falls back to Medium.",
    },
    {
      column: XLSX.utils.encode_col(headers.indexOf("Platform")),
      values: PLATFORMS.map((platform) => PLATFORM_LABELS[platform]),
      errorTitle: "Unknown platform",
      error:
        "Pick a value from the list, or keep yours — the import maps common spellings and falls back to Web.",
    },
  ]);
}

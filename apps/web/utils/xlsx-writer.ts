import JSZip from "jszip";
import * as XLSX from "xlsx";

/**
 * A small .xlsx writer for documents handed to clients, where the look
 * matters: fills, borders, merged cells, row heights, dropdowns.
 *
 * SheetJS's community build writes values but no styles, so other exports
 * patch styles in afterwards (xlsx-format.ts). A document laid out like a
 * client's own sign-off form needs a style per cell, which is simpler to
 * write directly. Text is written inline (no shared-string table).
 */

export type CellStyle = {
  bold?: boolean;
  size?: number;
  /** "FFFFFFFF" */
  color?: string;
  fill?: string;
  border?: "thin" | "medium";
  align?: "left" | "center" | "right";
  valign?: "top" | "center" | "bottom";
  wrap?: boolean;
  /** A number format such as "dd mmm yyyy". */
  numFmt?: string;
};

export type CellValue = string | number | null | undefined;

export type Validation = { sqref: string; errorTitle: string; error: string } & (
  | { type: "list"; values: readonly string[] }
  | { type: "date"; promptTitle: string; prompt: string }
);

/** Excel's limit for one cell, and the tallest a row can be. */
const CELL_MAX = 32_767;
const ROW_MAX_HEIGHT = 409;
const LINE_HEIGHT = 15;

type Cell = { value: CellValue; style?: CellStyle };

export class SheetBuilder {
  readonly rows = new Map<number, Map<number, Cell>>();
  readonly heights = new Map<number, number>();
  readonly merges: string[] = [];
  readonly validations: Validation[] = [];
  /** Column widths in characters, by 0-based column. */
  widths: number[] = [];
  gridLines = true;

  constructor(readonly name: string) {}

  /** A cell, by 0-based row and column. */
  set(row: number, col: number, value: CellValue, style?: CellStyle) {
    const cells = this.rows.get(row) ?? new Map<number, Cell>();
    cells.set(col, { value, style });
    this.rows.set(row, cells);
  }

  /** Cells merged into one: the value in the first, the style on all (so borders run round it). */
  merge(row1: number, col1: number, row2: number, col2: number, value: CellValue, style?: CellStyle) {
    for (let r = row1; r <= row2; r += 1) {
      for (let c = col1; c <= col2; c += 1) this.set(r, c, r === row1 && c === col1 ? value : null, style);
    }
    if (row1 !== row2 || col1 !== col2) {
      this.merges.push(XLSX.utils.encode_range({ s: { r: row1, c: col1 }, e: { r: row2, c: col2 } }));
    }
  }

  height(row: number, points: number) {
    this.heights.set(row, points);
  }
}

const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Characters XML 1.0 cannot carry at all.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

/** Each distinct style once, as the cellXfs index a cell's `s` names. */
class StyleTable {
  private fonts = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'];
  private fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
  private numFmts: string[] = [];
  private xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  private byKey = new Map<string, number>([["{}", 0]]);

  private static index(list: string[], xml: string) {
    const found = list.indexOf(xml);
    if (found !== -1) return found;
    list.push(xml);
    return list.length - 1;
  }

  of(style: CellStyle | undefined): number {
    if (!style) return 0;
    const key = JSON.stringify(style);
    const known = this.byKey.get(key);
    if (known !== undefined) return known;

    const font = StyleTable.index(
      this.fonts,
      `<font>${style.bold ? "<b/>" : ""}<sz val="${style.size ?? 11}"/>${style.color ? `<color rgb="${style.color}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`,
    );
    const fill = style.fill
      ? StyleTable.index(
          this.fills,
          `<fill><patternFill patternType="solid"><fgColor rgb="${style.fill}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const side = (name: string) => (style.border ? `<${name} style="${style.border}"><color auto="1"/></${name}>` : `<${name}/>`);
    const border = style.border
      ? StyleTable.index(this.borders, `<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`)
      : 0;
    const numFmt = style.numFmt ? 164 + StyleTable.index(this.numFmts, style.numFmt) : 0;
    const alignment =
      style.align || style.valign || style.wrap
        ? `<alignment${style.align ? ` horizontal="${style.align}"` : ""}${style.valign ? ` vertical="${style.valign}"` : ""}${style.wrap ? ' wrapText="1"' : ""}/>`
        : "";
    this.xfs.push(
      `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"` +
        ` applyFont="1"${fill ? ' applyFill="1"' : ""}${border ? ' applyBorder="1"' : ""}${numFmt ? ' applyNumberFormat="1"' : ""}` +
        (alignment ? ` applyAlignment="1">${alignment}</xf>` : "/>"),
    );
    const index = this.xfs.length - 1;
    this.byKey.set(key, index);
    return index;
  }

  xml(): string {
    const numFmts = this.numFmts.length
      ? `<numFmts count="${this.numFmts.length}">${this.numFmts
          .map((code, index) => `<numFmt numFmtId="${164 + index}" formatCode="${escapeXml(code)}"/>`)
          .join("")}</numFmts>`
      : "";
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      numFmts +
      `<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join("")}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join("")}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      "</styleSheet>"
    );
  }
}

/**
 * How tall a row of wrapped text needs to be: its tallest cell's lines, each
 * text line taking as many lines as it wraps to at the column's width.
 */
function fittedHeight(sheet: SheetBuilder, row: number, cells: Map<number, Cell>): number | undefined {
  const merged = new Set<number>();
  for (const ref of sheet.merges) {
    const range = XLSX.utils.decode_range(ref);
    if (range.s.r <= row && row <= range.e.r && (range.s.r !== range.e.r || range.s.c !== range.e.c)) {
      for (let c = range.s.c; c <= range.e.c; c += 1) merged.add(c);
    }
  }
  let lines = 0;
  for (const [col, cell] of cells) {
    if (!cell.style?.wrap || typeof cell.value !== "string" || !cell.value || merged.has(col)) continue;
    const width = Math.max(4, (sheet.widths[col] ?? 9) - 1);
    const count = cell.value.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0);
    lines = Math.max(lines, count);
  }
  return lines > 1 ? Math.min(ROW_MAX_HEIGHT, lines * LINE_HEIGHT) : undefined;
}

function cellXml(ref: string, cell: Cell, styles: StyleTable): string {
  const s = styles.of(cell.style);
  const style = s ? ` s="${s}"` : "";
  const { value } = cell;
  if (value === null || value === undefined || value === "") return style ? `<c r="${ref}"${style}/>` : "";
  if (typeof value === "number") return `<c r="${ref}"${style}><v>${value}</v></c>`;
  const text = value.length > CELL_MAX ? `${value.slice(0, CELL_MAX - 10)}\n… (cut)` : value;
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function validationXml(validation: Validation): string {
  const common =
    ` errorStyle="warning" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${validation.sqref}"` +
    ` errorTitle="${escapeXml(validation.errorTitle)}" error="${escapeXml(validation.error)}"`;
  if (validation.type === "date") {
    return (
      `<dataValidation type="date" operator="greaterThan"${common}` +
      ` promptTitle="${escapeXml(validation.promptTitle)}" prompt="${escapeXml(validation.prompt)}"><formula1>1</formula1></dataValidation>`
    );
  }
  return `<dataValidation type="list"${common}><formula1>"${escapeXml(validation.values.join(","))}"</formula1></dataValidation>`;
}

function sheetXml(sheet: SheetBuilder, styles: StyleTable): string {
  const rows = [...sheet.rows.keys(), ...sheet.heights.keys()]
    .filter((row, index, all) => all.indexOf(row) === index)
    .sort((a, b) => a - b);
  const rowsXml = rows
    .map((row) => {
      const cells = sheet.rows.get(row) ?? new Map<number, Cell>();
      const height = sheet.heights.get(row) ?? fittedHeight(sheet, row, cells);
      const content = [...cells.entries()]
        .sort(([a], [b]) => a - b)
        .map(([col, cell]) => cellXml(XLSX.utils.encode_cell({ r: row, c: col }), cell, styles))
        .join("");
      return `<row r="${row + 1}"${height ? ` ht="${height}" customHeight="1"` : ""}>${content}</row>`;
    })
    .join("");
  // From A1, so readers count rows and columns as Excel numbers them.
  let lastRow = 0;
  let lastCol = 0;
  for (const [row, cells] of sheet.rows) {
    lastRow = Math.max(lastRow, row);
    for (const col of cells.keys()) lastCol = Math.max(lastCol, col);
  }
  const dimension = `<dimension ref="${XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: lastCol } })}"/>`;
  const cols = sheet.widths.length
    ? `<cols>${sheet.widths
        .map((width, index) => (width ? `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>` : ""))
        .join("")}</cols>`
    : "";
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    dimension +
    `<sheetViews><sheetView workbookViewId="0"${sheet.gridLines ? "" : ' showGridLines="0"'}/></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    cols +
    `<sheetData>${rowsXml}</sheetData>` +
    (sheet.merges.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : "") +
    (sheet.validations.length
      ? `<dataValidations count="${sheet.validations.length}">${sheet.validations.map(validationXml).join("")}</dataValidations>`
      : "") +
    '<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
    '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    "</worksheet>"
  );
}

export async function writeWorkbook(sheets: SheetBuilder[]): Promise<Buffer> {
  const styles = new StyleTable();
  const zip = new JSZip();
  // Sheets first: writing them fills the style table.
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet, styles)));
  zip.file("xl/styles.xml", styles.xml());
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(
          (_, index) =>
            `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join("") +
      "</Types>",
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      "</Relationships>",
  );
  zip.file(
    "xl/workbook.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>` +
      "</workbook>",
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_, index) =>
            `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join("") +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      "</Relationships>",
  );
  return Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }));
}

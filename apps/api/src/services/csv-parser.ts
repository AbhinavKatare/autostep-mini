import { err, ok, type Result } from "../result.js";

export const CSV_COLUMN_MISMATCH_KEY = "__csvColumnMismatch";

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function tokenizeCsvRows(input: string): Result<string[][], string> {
  const text = stripBom(input);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (currentCell.length > 0) {
        return err("Malformed CSV: unexpected quote inside unquoted field");
      }
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentCell);
      currentCell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else if (ch === "\n") {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += ch;
    }
  }

  if (inQuotes) {
    return err("Malformed CSV: unclosed quoted field");
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return ok(rows);
}

function isBlankRow(row: readonly string[]): boolean {
  return row.length === 1 && (row[0] ?? "").trim().length === 0;
}

export function parseCsvRecords(rawCsv: string): Result<Record<string, unknown>[], string> {
  const tokenized = tokenizeCsvRows(rawCsv);
  if (!tokenized.ok) {
    return tokenized;
  }

  const nonEmptyRows = tokenized.value.filter((row) => !isBlankRow(row));
  const headerRow = nonEmptyRows[0];
  if (headerRow === undefined) {
    return err("CSV file is empty or missing a header row");
  }

  const headers = headerRow.map((h) => h.trim());
  if (headers.some((h) => h.length === 0)) {
    return err("CSV header row contains an empty column name");
  }

  const records: Record<string, unknown>[] = [];
  for (let rowIdx = 1; rowIdx < nonEmptyRows.length; rowIdx++) {
    const cells = nonEmptyRows[rowIdx];
    if (cells === undefined) {
      continue;
    }
    const obj: Record<string, unknown> = {};
    if (cells.length !== headers.length) {
      obj[CSV_COLUMN_MISMATCH_KEY] = `Expected ${headers.length} CSV columns, got ${cells.length}`;
    }
    for (let colIdx = 0; colIdx < headers.length; colIdx++) {
      const key = headers[colIdx];
      if (key !== undefined) {
        obj[key] = cells[colIdx] ?? "";
      }
    }
    records.push(obj);
  }

  return ok(records);
}

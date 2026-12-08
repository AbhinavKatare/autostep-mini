import type { ActivityRecord } from "./schema.js";

const CSV_HEADERS = [
  "id",
  "timestamp",
  "team",
  "person",
  "tool_source",
  "title",
  "description",
  "minutes_spent"
] as const;

function escapeCsvCell(value: string | number): string {
  const raw = String(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function recordToCsvRow(record: ActivityRecord): string {
  const cells: readonly (string | number)[] = [
    record.id,
    record.timestamp,
    record.team,
    record.person,
    record.tool_source,
    record.title,
    record.description,
    record.minutes_spent
  ];
  return cells.map(escapeCsvCell).join(",");
}

export function toCsv(records: readonly ActivityRecord[]): string {
  const headerLine = CSV_HEADERS.join(",");
  const rows = records.map(recordToCsvRow);
  return `${[headerLine, ...rows].join("\n")}\n`;
}

"use client";

import { Loader2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { AutostepApiError } from "@/lib/api/client";
import type { ImportSummary } from "@/lib/api/schemas";
import { useImportActivitiesMutation } from "@/lib/query/hooks";
import { cn } from "@/lib/utils";

interface PreviewRow {
  readonly rowNumber: number;
  readonly timestamp: string;
  readonly team: string;
  readonly person: string;
  readonly toolSource: string;
  readonly title: string;
  readonly minutesSpent: string;
}

interface ParsedFilePreview {
  readonly format: "CSV" | "JSON";
  readonly totalRows: number;
  readonly rows: readonly PreviewRow[];
  readonly previewWarning?: string;
}

const MAX_PREVIEW_ROWS = 10;

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    if (ch === '"') {
      const next = line[i + 1];
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  fields.push(current.trim());
  return fields;
}

function readCellString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
    if (typeof val === "number" || typeof val === "boolean") {
      return String(val);
    }
  }
  return "—";
}

function buildPreviewFromRecords(
  records: readonly unknown[],
  format: "CSV" | "JSON"
): ParsedFilePreview {
  const rows: PreviewRow[] = records.slice(0, MAX_PREVIEW_ROWS).map((item, idx) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return {
        rowNumber: idx + 1,
        timestamp: "—",
        team: "—",
        person: "—",
        toolSource: "—",
        title: String(item),
        minutesSpent: "—"
      };
    }
    const rec = item as Record<string, unknown>;
    return {
      rowNumber: idx + 1,
      timestamp: readCellString(rec, ["timestamp", "date", "created_at"]),
      team: readCellString(rec, ["team", "department"]),
      person: readCellString(rec, ["person", "user", "employee"]),
      toolSource: readCellString(rec, ["tool_source", "tool", "source"]),
      title: readCellString(rec, ["title", "task", "activity"]),
      minutesSpent: readCellString(rec, ["minutes_spent", "minutes", "duration_minutes"])
    };
  });

  return {
    format,
    totalRows: records.length,
    rows
  };
}

async function parseFilePreview(file: File): Promise<ParsedFilePreview> {
  const lowerName = file.name.toLowerCase();
  const text = await file.text();
  const trimmed = text.trim();

  const looksJson =
    lowerName.endsWith(".json") ||
    file.type.includes("json") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith("{");

  if (looksJson) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      let arrayCandidate: unknown[] | undefined;
      if (Array.isArray(parsed)) {
        arrayCandidate = parsed;
      } else if (typeof parsed === "object" && parsed !== null) {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj["activities"])) arrayCandidate = obj["activities"];
        else if (Array.isArray(obj["items"])) arrayCandidate = obj["items"];
        else if (Array.isArray(obj["rows"])) arrayCandidate = obj["rows"];
      }
      if (arrayCandidate === undefined) {
        return {
          format: "JSON",
          totalRows: 0,
          rows: [],
          previewWarning: "JSON must be an array of activity objects (or { activities: [...] })."
        };
      }
      return buildPreviewFromRecords(arrayCandidate, "JSON");
    } catch (cause: unknown) {
      return {
        format: "JSON",
        totalRows: 0,
        rows: [],
        previewWarning: `Invalid JSON preview: ${cause instanceof Error ? cause.message : String(cause)}`
      };
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return {
      format: "CSV",
      totalRows: 0,
      rows: [],
      previewWarning: "CSV file is empty."
    };
  }

  const headers = parseCsvLine(lines[0] ?? "").map((h) => h.toLowerCase());
  const dataLines = lines.slice(1);
  const objects = dataLines.map((line) => {
    const cells = parseCsvLine(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((header, idx) => {
      if (header.length > 0) {
        obj[header] = cells[idx] ?? "";
      }
    });
    return obj;
  });

  return buildPreviewFromRecords(objects, "CSV");
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ImportActivitiesDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function ImportActivitiesDialog({
  open,
  onClose
}: ImportActivitiesDialogProps): JSX.Element | null {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ParsedFilePreview | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [importResult, setImportResult] = useState<ImportSummary | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importMutation = useImportActivitiesMutation();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !importMutation.isPending) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, importMutation.isPending, onClose]);

  if (!open) {
    return null;
  }

  const handleSelectFile = async (file: File): Promise<void> => {
    setSelectedFile(file);
    setImportResult(null);
    setUploadError(null);
    setUploadProgress(0);
    const parsedPreview = await parseFilePreview(file);
    setPreview(parsedPreview);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped !== undefined) {
      void handleSelectFile(dropped);
    }
  };

  const handleImport = (): void => {
    if (selectedFile === null || importMutation.isPending) return;
    setUploadError(null);
    setImportResult(null);
    setUploadProgress(5);

    importMutation.mutate(
      {
        file: selectedFile,
        onProgress: setUploadProgress
      },
      {
        onSuccess(summary) {
          setUploadProgress(100);
          setImportResult(summary);
        },
        onError(error) {
          setUploadProgress(0);
          setUploadError(
            error instanceof AutostepApiError
              ? error.message
              : error instanceof Error
                ? error.message
                : "Upload failed"
          );
        }
      }
    );
  };

  const handleReset = (): void => {
    setSelectedFile(null);
    setPreview(null);
    setUploadProgress(0);
    setImportResult(null);
    setUploadError(null);
    if (fileInputRef.current !== null) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import Activities CSV or JSON"
    >
      <div
        className="fixed inset-0 bg-foreground/25"
        onClick={() => {
          if (!importMutation.isPending) onClose();
        }}
      />

      <div className="relative z-10 flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-lg">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Import work activities</h2>
            <p className="text-xs text-muted-foreground">
              Upload CSV or JSON activity logs (duplicates are skipped automatically)
            </p>
          </div>

          <Button
            variant="ghost"
            size="icon"
            disabled={importMutation.isPending}
            onClick={onClose}
            aria-label="Close import dialog"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* Drag-and-drop dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragEnter={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center rounded border border-dashed px-6 py-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isDragging
                ? "border-primary bg-primary/10"
                : "border-border hover:border-primary/50 hover:bg-accent/40"
            )}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file !== undefined) {
                  void handleSelectFile(file);
                }
              }}
            />
            <Upload className="h-4 w-4 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium">
              {selectedFile !== null
                ? selectedFile.name
                : "Drop a CSV or JSON file here, or click to browse"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {selectedFile !== null && preview !== null
                ? `${preview.format}, ${formatFileSize(selectedFile.size)}, ${preview.totalRows} rows detected`
                : "Required columns: timestamp, team, person, tool_source, title, description, minutes_spent"}
            </p>
          </div>

          {/* Preview warning */}
          {preview?.previewWarning !== undefined && (
            <div className="rounded border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
              {preview.previewWarning}
            </div>
          )}

          {/* First 10 rows preview table */}
          {preview !== null && preview.rows.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">
                  Preview (first {preview.rows.length} of {preview.totalRows} rows)
                </p>
                <Badge variant="secondary">{preview.format}</Badge>
              </div>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b bg-muted/50 text-muted-foreground">
                      <th className="px-2.5 py-2">#</th>
                      <th className="px-2.5 py-2">Timestamp</th>
                      <th className="px-2.5 py-2">Team</th>
                      <th className="px-2.5 py-2">Person</th>
                      <th className="px-2.5 py-2">Tool</th>
                      <th className="px-2.5 py-2">Title</th>
                      <th className="px-2.5 py-2 text-right">Min</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.rows.map((row) => (
                      <tr key={row.rowNumber} className="bg-background/40">
                        <td className="px-2.5 py-1.5 tabular-nums text-muted-foreground">
                          {row.rowNumber}
                        </td>
                        <td className="max-w-[140px] truncate px-2.5 py-1.5 font-mono text-[11px]">
                          {row.timestamp}
                        </td>
                        <td className="px-2.5 py-1.5">{row.team}</td>
                        <td className="px-2.5 py-1.5">{row.person}</td>
                        <td className="px-2.5 py-1.5">
                          <Badge variant="outline" className="text-[10px]">
                            {row.toolSource}
                          </Badge>
                        </td>
                        <td className="max-w-[210px] truncate px-2.5 py-1.5 font-medium">
                          {row.title}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">
                          {row.minutesSpent}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Upload Progress */}
          {(importMutation.isPending || uploadProgress > 0) && (
            <div className="space-y-1.5 rounded-lg border bg-background/50 p-3">
              <div className="flex items-center justify-between text-xs font-medium">
                <span>
                  {importMutation.isPending ? "Uploading & validating rows..." : "Upload complete"}
                </span>
                <span className="tabular-nums text-muted-foreground">{uploadProgress}%</span>
              </div>
              <Progress value={uploadProgress} />
            </div>
          )}

          {/* Request-level API error */}
          {uploadError !== null && (
            <div className="rounded border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
              <p className="font-semibold">Import failed</p>
              <p className="mt-0.5">{uploadError}</p>
            </div>
          )}

          {/* Import summary & per-row API validation errors */}
          {importResult !== null && (
            <div className="space-y-3 border-t border-border pt-4">
              <p className="text-sm font-semibold text-foreground">Import summary</p>

              <div className="grid grid-cols-3 divide-x divide-border border-y border-border text-center">
                <div className="py-2.5">
                  <p className="text-xs text-muted-foreground">Inserted</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                    {importResult.inserted}
                  </p>
                </div>
                <div className="py-2.5">
                  <p className="text-xs text-muted-foreground">Duplicates skipped</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                    {importResult.skipped}
                  </p>
                </div>
                <div className="py-2.5">
                  <p className="text-xs text-muted-foreground">Row errors</p>
                  <p
                    className={cn(
                      "mt-0.5 text-base font-semibold tabular-nums",
                      importResult.errors.length > 0 ? "text-destructive" : "text-foreground"
                    )}
                  >
                    {importResult.errors.length}
                  </p>
                </div>
              </div>

              {importResult.errors.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-destructive">
                    Row validation errors from API
                  </p>
                  <div className="max-h-40 overflow-y-auto rounded border border-destructive/30">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b bg-destructive/10 text-destructive">
                          <th className="w-16 px-3 py-1.5">Row</th>
                          <th className="px-3 py-1.5">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {importResult.errors.map((errItem, idx) => (
                          <tr key={`${errItem.row}_${idx}`}>
                            <td className="px-3 py-1.5 font-mono tabular-nums">#{errItem.row}</td>
                            <td className="px-3 py-1.5 text-foreground">{errItem.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-border bg-card px-6 py-3.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleReset}
            disabled={selectedFile === null || importMutation.isPending}
          >
            Clear file
          </Button>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={importMutation.isPending}
            >
              Close
            </Button>
            <Button
              size="sm"
              onClick={handleImport}
              disabled={selectedFile === null || importMutation.isPending}
            >
              {importMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Importing...
                </>
              ) : (
                "Import activities"
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

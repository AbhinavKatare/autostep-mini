import { err, ok, type Result } from "../../result.js";
import { repoErr, type RepoError } from "./errors.js";

export interface DateRange {
  readonly from: string;
  readonly to: string;
}

export interface NormalizedDateRange {
  readonly fromIso: string;
  readonly toIso: string;
}

export function normalizeDateRange(range: DateRange): Result<NormalizedDateRange, RepoError> {
  const fromDate = new Date(range.from);
  const toDate = new Date(range.to);

  if (Number.isNaN(fromDate.getTime())) {
    return err(repoErr("invalid_input", `Invalid start timestamp "${range.from}"`));
  }
  if (Number.isNaN(toDate.getTime())) {
    return err(repoErr("invalid_input", `Invalid end timestamp "${range.to}"`));
  }
  if (fromDate.getTime() >= toDate.getTime()) {
    return err(
      repoErr("invalid_input", `Invalid date range: "${range.from}" must be before "${range.to}"`)
    );
  }

  return ok({
    fromIso: fromDate.toISOString(),
    toIso: toDate.toISOString()
  });
}

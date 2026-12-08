import { z } from "zod";

export const ToolSourceSchema = z.enum(["Jira", "Slack", "Google Sheets", "Email"]);
export type ToolSource = z.infer<typeof ToolSourceSchema>;

export const TeamSchema = z.enum([
  "Sales",
  "Finance",
  "Operations",
  "People",
  "Engineering",
  "Marketing"
]);
export type Team = z.infer<typeof TeamSchema>;

export const PatternIdSchema = z.enum([
  "weekly_sales_report",
  "leads_form_to_crm",
  "invoice_pdf_entry",
  "chasing_approvals_slack",
  "status_sheet_from_jira",
  "onboarding_checklist_emails"
]);
export type PatternId = z.infer<typeof PatternIdSchema>;

export const ActivityRecordSchema = z.object({
  id: z.string().regex(/^act_\d{4}$/),
  timestamp: z.string().datetime(),
  team: TeamSchema,
  person: z.string().min(1),
  tool_source: ToolSourceSchema,
  title: z.string().min(1),
  description: z.string().min(1),
  minutes_spent: z.number().int().positive()
});
export type ActivityRecord = z.infer<typeof ActivityRecordSchema>;

export const ActivityLabelRecordSchema = z.object({
  id: z.string().regex(/^act_\d{4}$/),
  pattern: PatternIdSchema.nullable()
});
export type ActivityLabelRecord = z.infer<typeof ActivityLabelRecordSchema>;

export interface DraftActivity {
  readonly timestamp: string;
  readonly team: Team;
  readonly person: string;
  readonly tool_source: ToolSource;
  readonly title: string;
  readonly description: string;
  readonly minutes_spent: number;
  readonly pattern: PatternId | null;
}

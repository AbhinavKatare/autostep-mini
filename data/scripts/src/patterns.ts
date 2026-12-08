import type { NonEmptyArray, Rng, WeightedItem } from "./random.js";
import type { PatternId, ToolSource } from "./schema.js";

export interface PatternDef {
  readonly id: PatternId;
  readonly label: string;
  readonly performers: NonEmptyArray<string>;
  readonly tools: NonEmptyArray<WeightedItem<ToolSource>>;
  readonly weekdayWeights: readonly [number, number, number, number, number];
  readonly hourRange: readonly [number, number];
  readonly minutesRange: readonly [number, number];
  readonly titles: NonEmptyArray<string>;
  readonly descriptions: NonEmptyArray<string>;
  readonly slots: Readonly<Record<string, NonEmptyArray<string>>>;
}

export function fillTemplate(
  template: string,
  slotValues: Readonly<Record<string, string>>
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const replacement = slotValues[key];
    return replacement !== undefined ? replacement : match;
  });
}

export function pickSlots(
  slots: Readonly<Record<string, NonEmptyArray<string>>>,
  rng: Rng,
  weekNumber: number
): Record<string, string> {
  const result: Record<string, string> = {
    week: `W${String(weekNumber).padStart(2, "0")}`
  };
  for (const [key, choices] of Object.entries(slots)) {
    result[key] = rng.pick(choices);
  }
  return result;
}

export const PATTERNS: NonEmptyArray<PatternDef> = [
  {
    id: "weekly_sales_report",
    label: "Weekly sales report formatting",
    performers: ["Maya Patel", "Liam O'Connor", "Sofia Alvarez"],
    tools: [
      { value: "Google Sheets", weight: 80 },
      { value: "Email", weight: 20 }
    ],
    weekdayWeights: [40, 10, 5, 10, 35],
    hourRange: [8, 17],
    minutesRange: [45, 90],
    titles: [
      "Weekly sales report formatting",
      "Format weekly sales numbers for leadership",
      "Clean up sales report before Monday sync",
      "sales report - fix formatting again",
      "Weekly pipeline report: reformat pivot tables ({region})",
      "Tidy up {week} sales sheet columns and totals",
      "Re-style {region} sales rollup for {manager}",
      "Format regional revenue deck & summary tab"
    ],
    descriptions: [
      "Normalized currency formatting, merged {region} sub-totals, and fixed broken pivot ranges for {week} before sending to {manager}.",
      "Cleaned up pasted CSV columns in the weekly {region} sales tracker and aligned conditional formatting rules.",
      "Rebuilt summary pivot tables for {week} regional pipeline numbers and emailed snapshot to {manager}.",
      "Manually adjusted column widths, date formats, and rep rollups in the {region} sales workbook.",
      "Double-checked formula references across {region} tabs and exported formatted weekly sales PDF for {manager}."
    ],
    slots: {
      region: ["EMEA", "North America", "APAC", "Enterprise", "Mid-Market"],
      manager: ["Marcus Reed", "Chloe Bennett", "VP Sales", "leadership"]
    }
  },
  {
    id: "leads_form_to_crm",
    label: "Copying new leads from form to CRM",
    performers: ["Noah Kim", "Hannah Brooks", "Camille Laurent", "Tyler Grant"],
    tools: [
      { value: "Google Sheets", weight: 50 },
      { value: "Email", weight: 50 }
    ],
    weekdayWeights: [20, 20, 20, 20, 20],
    hourRange: [9, 18],
    minutesRange: [15, 40],
    titles: [
      "Copying new leads from form to CRM",
      "Move webform leads into CRM",
      "Transfer inbound leads from {form} sheet to HubSpot",
      "Manual lead entry from {form}",
      "copy {count} {campaign} leads into crm",
      "Import {form} submissions to CRM records",
      "Log new inbound inquiries from {campaign} into CRM"
    ],
    descriptions: [
      "Copied {count} new {form} submissions from the export sheet into CRM fields and tagged the {campaign} campaign.",
      "Deduplicated company names and manually keyed {count} inbound leads from {form} emails into HubSpot.",
      "Transferred contact details, job titles, and notes for {count} {campaign} signups from {form} into CRM.",
      "Checked incoming {form} notifications and created matching lead records in CRM with owner assignment.",
      "Batch-entered {count} demo requests from {form} spreadsheet into CRM pipeline for {campaign}."
    ],
    slots: {
      count: ["8", "12", "15", "19", "24", "31"],
      form: [
        "Typeform responses",
        "contact-us webform",
        "demo request form",
        "partner intake form"
      ],
      campaign: ["Q4 webinar", "autumn outbound", "product launch", "paid search", "newsletter"]
    }
  },
  {
    id: "invoice_pdf_entry",
    label: "Invoice data entry from PDFs",
    performers: ["Priya Nair", "Daniel Cho", "Rachel Foster"],
    tools: [
      { value: "Email", weight: 60 },
      { value: "Google Sheets", weight: 40 }
    ],
    weekdayWeights: [10, 28, 30, 22, 10],
    hourRange: [9, 17],
    minutesRange: [30, 75],
    titles: [
      "Invoice data entry from PDFs",
      "Key {vendor} invoices into AP sheet",
      "Retype PDF invoice totals into ledger",
      "enter {count} pdf invoices ({month})",
      "Transcribe {vendor} billing PDFs into finance tracker",
      "Copy line items from emailed PDF invoices to AP workbook",
      "Manual AP entry for {month} vendor PDFs"
    ],
    descriptions: [
      "Opened {count} PDF attachments from {vendor} and typed invoice numbers, tax amounts, and due dates into the {month} AP sheet.",
      "Manually transcribed line-item totals from {vendor} PDF statements into the accounts payable ledger.",
      "Downloaded {count} vendor invoice PDFs from billing inbox and entered cost centers for {month} close.",
      "Cross-checked PO numbers on {vendor} PDF invoices and keyed payment amounts into the AP tracking spreadsheet.",
      "Extracted subtotal, VAT, and net-30 terms from {count} emailed PDF invoices for {month} reconciliation."
    ],
    slots: {
      vendor: [
        "Acme Cloud",
        "Northstar Logistics",
        "Brightline Media",
        "Apex Staffing",
        "Veridian Legal"
      ],
      count: ["5", "7", "9", "11", "14"],
      month: ["September", "October", "November"]
    }
  },
  {
    id: "chasing_approvals_slack",
    label: "Chasing approvals on Slack",
    performers: ["Elena Volkov", "Jordan Hayes", "Owen Murphy", "Tessa Lindqvist"],
    tools: [{ value: "Slack", weight: 100 }],
    weekdayWeights: [20, 20, 20, 20, 20],
    hourRange: [9, 18],
    minutesRange: [10, 25],
    titles: [
      "Chasing approvals on Slack",
      "Ping {approver} for {request_type} sign-off",
      "Follow up on pending {request_type} approvals in {channel}",
      "nudging approvers again ({request_type})",
      "Slack reminder for overdue {request_type} approval",
      "Check status of {request_type} sign-off with {approver}",
      "Bumping {channel} thread for {request_type} greenlight"
    ],
    descriptions: [
      "Sent follow-up DMs to {approver} and bumped the {channel} thread waiting on {request_type} sign-off.",
      "Checked which managers had not reacted in {channel} and pinged {approver} to unblock {request_type}.",
      "Followed up twice on Slack for pending {request_type} approvals before end-of-day cutoff.",
      "Nudged {approver} in {channel} with link to the {request_type} doc after 48 hours without response.",
      "Tracked down missing {request_type} sign-off across two Slack threads and confirmed next steps with {approver}."
    ],
    slots: {
      approver: ["dept leads", "budget owners", "legal & finance", "team managers", "VP Ops"],
      request_type: ["PO", "expense", "software renewal", "contractor", "travel"],
      channel: ["#finance", "#ops-approvals", "#procurement", "#budget-signoff"]
    }
  },
  {
    id: "status_sheet_from_jira",
    label: "Updating status spreadsheet from Jira",
    performers: ["Arjun Mehta", "Kira Takahashi", "Samira Haddad", "Caleb Ortiz"],
    tools: [
      { value: "Jira", weight: 60 },
      { value: "Google Sheets", weight: 40 }
    ],
    weekdayWeights: [35, 10, 10, 35, 10],
    hourRange: [9, 17],
    minutesRange: [20, 50],
    titles: [
      "Updating status spreadsheet from Jira",
      "Sync Jira ticket statuses into project tracker sheet",
      "Copy {sprint} progress from Jira to status doc",
      "update {project} tracker sheet from jira ({count} tickets)",
      "Manual Jira-to-Sheets status refresh for {project}",
      "Pull {project} blockers and ETAs from Jira into sheet",
      "Cross-post {sprint} Jira ticket states to delivery sheet"
    ],
    descriptions: [
      "Filtered {project} tickets for {sprint} in Jira and copied current status, owner, and ETA across {count} rows in the status sheet.",
      "Updated the stakeholder Google Sheet by checking {count} {project} issues in Jira one by one.",
      "Exported {sprint} progress from Jira board {project} and pasted status changes into the weekly delivery spreadsheet.",
      "Reconciled {count} in-progress and blocked tickets in {project} between Jira and the cross-team status tracker.",
      "Refreshed milestone dates and ticket counts for {project} ({sprint}) in the shared status spreadsheet."
    ],
    slots: {
      project: ["CORE", "PLATFORM", "DATA", "INFRA", "PORTAL"],
      sprint: ["Sprint 18", "Sprint 19", "Sprint 20", "Sprint 21", "Sprint 22"],
      count: ["14", "18", "23", "27", "32"]
    }
  },
  {
    id: "onboarding_checklist_emails",
    label: "Onboarding checklist emails",
    performers: ["Amara Okafor", "Benny Morales", "Grace Chen"],
    tools: [{ value: "Email", weight: 100 }],
    weekdayWeights: [42, 33, 10, 8, 7],
    hourRange: [8, 16],
    minutesRange: [25, 45],
    titles: [
      "Onboarding checklist emails",
      "Send new-hire checklist to {hire}",
      "Email onboarding to-dos to {dept} hiring manager",
      "prep & send onboarding email for {hire}",
      "First-week checklist email for {dept} starter ({start_date})",
      "Dispatch IT & HR onboarding checklist for {hire}",
      "Follow-up onboarding instructions email ({hire})"
    ],
    descriptions: [
      "Customized and sent the pre-start onboarding checklist email to {hire} ahead of their {start_date} start in {dept}.",
      "Emailed week-one setup tasks, laptop shipping info, and policy links to {hire} and their {dept} manager.",
      "Compiled the standard onboarding checklist template for {hire} ({start_date}) and copied IT and facilities.",
      "Sent day-one orientation schedule and checklist items via email for incoming {dept} hire {hire}.",
      "Manually updated dates and buddy details in the onboarding email thread for {hire} starting {start_date}."
    ],
    slots: {
      hire: [
        "Alex Rivera",
        "Priya Sharma",
        "Jordan Kim",
        "Taylor Brooks",
        "Morgan Ellis",
        "Samira Patel"
      ],
      start_date: ["next Monday", "1st of the month", "mid-month", "upcoming Monday"],
      dept: ["Engineering", "Sales", "Operations", "Marketing", "Finance"]
    }
  }
];

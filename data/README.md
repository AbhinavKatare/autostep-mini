# Data Directory

- `sample-events.json` — Committed sample data for local development and testing.
- `autostep.db` (and any `*.db`, `*.sqlite`, `*.sqlite3` files) — Local SQLite database files, ignored by Git via root `.gitignore`.

## Activity Dataset

Deterministic synthetic work-activity dataset for a fictional 40-person company across 6 teams (`Sales`, `Finance`, `Operations`, `People`, `Engineering`, `Marketing`) over 12 weekday-only weeks (`2026-09-07` to `2026-11-27` UTC, 08:30–18:30).

### Generating the Data

```bash
# Default deterministic seed (42)
pnpm data:generate

# Custom seed
pnpm data:generate -- --seed 7
```

Outputs:

- `data/activity.json` — 600 records (`act_0001`–`act_0600`) sorted by `timestamp`
- `data/activity.csv` — Same 600 records in RFC-4180 CSV format (601 lines including header)
- `data/activity.labels.json` — Ground-truth pattern mapping (`id` → `pattern` or `null` for noise) so clustering quality can be verified without leaking labels into `activity.json` or `activity.csv`

Fields in `activity.json` and `activity.csv`:

`id`, `timestamp`, `team`, `person`, `tool_source` (`Jira` | `Slack` | `Google Sheets` | `Email`), `title`, `description`, `minutes_spent`.

### Composition (600 records)

- **360 pattern records (60%)** — 60 records for each of the 6 hidden repetitive workflows (5 per pattern per week × 12 weeks)
- **240 noise records (40%)** — One-off team tasks across all 40 people (20 per week × 12 weeks)

### Hidden Repetitive Patterns (Ground Truth)

| Pattern ID                    | Workflow                              | Teams / Performers                                                                         | Tool Mix                         | Cadence & Minutes        | Example Phrasings                                                                                                                                         |
| ----------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `weekly_sales_report`         | Weekly sales report formatting        | Sales (`Maya Patel`, `Liam O'Connor`, `Sofia Alvarez`)                                     | Google Sheets (80%), Email (20%) | Mostly Mon & Fri; 45–90m | `"Weekly sales report formatting"`, `"Format weekly sales numbers for leadership"`, `"sales report - fix formatting again"`                               |
| `leads_form_to_crm`           | Copying new leads from form to CRM    | Sales & Marketing (`Noah Kim`, `Hannah Brooks`, `Camille Laurent`, `Tyler Grant`)          | Google Sheets (50%), Email (50%) | Mon–Fri even; 15–40m     | `"Copying new leads from form to CRM"`, `"Move webform leads into CRM"`, `"copy 15 Q4 webinar leads into crm"`                                            |
| `invoice_pdf_entry`           | Invoice data entry from PDFs          | Finance (`Priya Nair`, `Daniel Cho`, `Rachel Foster`)                                      | Email (60%), Google Sheets (40%) | Heavier Tue–Thu; 30–75m  | `"Invoice data entry from PDFs"`, `"Key Acme Cloud invoices into AP sheet"`, `"Retype PDF invoice totals into ledger"`                                    |
| `chasing_approvals_slack`     | Chasing approvals on Slack            | Operations & Finance (`Elena Volkov`, `Jordan Hayes`, `Owen Murphy`, `Tessa Lindqvist`)    | Slack (100%)                     | Mon–Fri even; 10–25m     | `"Chasing approvals on Slack"`, `"Ping dept leads for PO sign-off"`, `"nudging approvers again (expense)"`                                                |
| `status_sheet_from_jira`      | Updating status spreadsheet from Jira | Engineering & Operations (`Arjun Mehta`, `Kira Takahashi`, `Samira Haddad`, `Caleb Ortiz`) | Jira (60%), Google Sheets (40%)  | Mostly Mon & Thu; 20–50m | `"Updating status spreadsheet from Jira"`, `"Sync Jira ticket statuses into project tracker sheet"`, `"update CORE tracker sheet from jira (18 tickets)"` |
| `onboarding_checklist_emails` | Onboarding checklist emails           | People (`Amara Okafor`, `Benny Morales`, `Grace Chen`)                                     | Email (100%)                     | Mostly Mon & Tue; 25–45m | `"Onboarding checklist emails"`, `"Send new-hire checklist to Alex Rivera"`, `"prep & send onboarding email for Priya Sharma"`                            |

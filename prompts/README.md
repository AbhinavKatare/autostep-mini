# Versioned Prompt Templates

Prompt templates are stored separately from application code and loaded by `apps/api/src/services/prompt-loader.ts`.

## Cluster Labeling (`v1`)

- `cluster-labeling.v1.system.txt` — System instructions, `ease_score` (1–5) rubric, and strict JSON output contract (`label`, `summary`, `ease_score`, `ease_rationale`, `suggested_automation`, `risks`).
- `cluster-labeling.v1.user.txt` — User prompt template accepting `{{count}}`, `{{avg_minutes}}`, `{{tools_involved}}`, `{{people_count}}`, and `{{representative_activities}}`.
- `cluster-labeling.v1.retry.txt` — Single-retry repair prompt accepting `{{validation_error}}` and `{{previous_output}}`.

## Automation Analyst Chat Agent (`v1`)

- `agent-analyst.v1.system.txt` — System instructions for `POST /api/v1/agent/chat` grounding answers in shared tool results, citing exact numbers, avoiding fabricated data, and recovering gracefully from tool errors.

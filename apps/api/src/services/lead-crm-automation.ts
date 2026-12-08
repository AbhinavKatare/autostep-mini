import { z } from "zod";
import type { Db } from "../db/client.js";
import type { Automation } from "../db/models.js";
import { insertAutomationRun } from "../db/repositories/automation-runs.repo.js";
import { getCluster } from "../db/repositories/clusters.repo.js";
import { insertLeadIfNotExists } from "../db/repositories/leads.repo.js";
import { listOpportunities } from "../db/repositories/opportunities.repo.js";
import { err, ok, type Result } from "../result.js";
import type {
  AutomationExecutionContext,
  AutomationExecutionOutcome,
  AutomationHandler,
  AutomationHandlerRegistry,
  createAutomationHandlerRegistry
} from "./webhook-processor.js";

export const LEAD_TO_CRM_AUTOMATION_TYPE = "lead_form_to_crm";
export const DEFAULT_BASELINE_MINUTES_SAVED = 15;

const NonEmptyTrimmed = z.string().trim().min(1);

const RawLeadFieldsSchema = z.object({
  email: z.string().trim().email("Valid lead email is required"),
  name: NonEmptyTrimmed.optional(),
  full_name: NonEmptyTrimmed.optional(),
  first_name: NonEmptyTrimmed.optional(),
  last_name: NonEmptyTrimmed.optional(),
  company: z.string().trim().optional(),
  company_name: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  source: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  external_id: z.string().trim().optional(),
  lead_id: z.string().trim().optional()
});

export interface NormalizedLeadInput {
  readonly email: string;
  readonly name: string;
  readonly company: string;
  readonly phone: string | null;
  readonly source: string;
  readonly notes: string | null;
  readonly externalId: string | null;
}

function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizePhone(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const cleaned = collapseSpaces(raw);
  return cleaned.length > 0 ? cleaned : null;
}

function unwrapLeadEnvelope(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return payload;
  }
  const obj = payload as Record<string, unknown>;
  const nested = obj["lead"] ?? obj["data"];
  if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
    return nested;
  }
  return payload;
}

export function validateAndNormalizeLeadPayload(
  payload: unknown
): Result<NormalizedLeadInput, string> {
  const candidate = unwrapLeadEnvelope(payload);
  const parsed = RawLeadFieldsSchema.safeParse(candidate);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
      .join("; ");
    return err(details);
  }

  const raw = parsed.data;
  const email = raw.email.trim().toLowerCase();

  const combinedNameParts = [raw.first_name, raw.last_name]
    .filter((part): part is string => part !== undefined && part.trim().length > 0)
    .map(collapseSpaces)
    .join(" ");

  const resolvedName = collapseSpaces(raw.name ?? raw.full_name ?? combinedNameParts);
  if (resolvedName.length === 0) {
    return err("name (or full_name / first_name) is required");
  }

  const companyCandidate = raw.company ?? raw.company_name ?? "";
  const resolvedCompany = collapseSpaces(companyCandidate);
  const emailDomainFallback = email.split("@")[1] ?? "Unknown";
  const company = resolvedCompany.length > 0 ? resolvedCompany : emailDomainFallback;

  const sourceCandidate = raw.source ? collapseSpaces(raw.source).toLowerCase() : "webform";
  const source = sourceCandidate.length > 0 ? sourceCandidate : "webform";

  const notes = raw.notes && raw.notes.trim().length > 0 ? collapseSpaces(raw.notes) : null;
  const externalIdCandidate = raw.external_id ?? raw.lead_id;
  const externalId =
    externalIdCandidate && externalIdCandidate.trim().length > 0
      ? externalIdCandidate.trim()
      : null;

  return ok({
    email,
    name: resolvedName,
    company,
    phone: normalizePhone(raw.phone),
    source,
    notes,
    externalId
  });
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function resolveBaselineMinutesPerRun(db: Db, automation: Automation): number {
  const configured = automation.config["minutes_saved_per_run"];
  if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) {
    return roundTo2(configured);
  }

  const oppsRes = listOpportunities(db);
  if (oppsRes.ok) {
    const match = oppsRes.value.find((item) => item.cluster.id === automation.clusterId);
    if (match !== undefined && match.opportunity.avgMinutes > 0) {
      return roundTo2(match.opportunity.avgMinutes);
    }
  }

  const clusterRes = getCluster(db, automation.clusterId);
  if (clusterRes.ok && clusterRes.value.taskCount > 0 && clusterRes.value.totalMinutes > 0) {
    return roundTo2(clusterRes.value.totalMinutes / clusterRes.value.taskCount);
  }

  return DEFAULT_BASELINE_MINUTES_SAVED;
}

function resolveSlackWebhookUrl(
  automation: Automation,
  defaultSlackUrl?: string
): string | undefined {
  const override = automation.config["slack_webhook_url"];
  if (typeof override === "string" && override.trim().length > 0) {
    return override.trim();
  }
  if (defaultSlackUrl !== undefined && defaultSlackUrl.trim().length > 0) {
    return defaultSlackUrl.trim();
  }
  return undefined;
}

function sanitizeSlackError(rawMessage: string, slackWebhookUrl: string): string {
  return rawMessage
    .replaceAll(slackWebhookUrl, "[REDACTED_SLACK_WEBHOOK]")
    .replace(/https:\/\/hooks\.slack\.com\/services\/[^\s"']+/gi, "[REDACTED_SLACK_WEBHOOK]");
}

async function sendSlackNotification(params: {
  readonly slackWebhookUrl?: string;
  readonly fetchImpl: typeof fetch;
  readonly logger: AutomationExecutionContext["logger"];
  readonly leadId: number;
  readonly lead: NormalizedLeadInput;
  readonly automation: Automation;
  readonly minutesSaved: number;
}): Promise<{
  readonly mode: "webhook" | "log_only";
  readonly notified: boolean;
  readonly error?: string;
}> {
  const message =
    `New lead synced to CRM: ${params.lead.name} <${params.lead.email}> (${params.lead.company}) ` +
    `[source=${params.lead.source}, lead_id=${params.leadId}, automation="${params.automation.name}", saved=${params.minutesSaved}m]`;

  if (params.slackWebhookUrl === undefined) {
    params.logger.info(
      {
        leadId: params.leadId,
        email: params.lead.email,
        company: params.lead.company,
        automationId: params.automation.id
      },
      `[Slack log-only] ${message}`
    );
    return { mode: "log_only", notified: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 5_000);

  try {
    const response = await params.fetchImpl(params.slackWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: message }),
      signal: controller.signal
    });
    if (!response.ok) {
      const errorText = `Slack webhook returned HTTP ${response.status}`;
      params.logger.warn(
        { status: response.status, leadId: params.leadId, automationId: params.automation.id },
        errorText
      );
      return { mode: "webhook", notified: false, error: errorText };
    }
    return { mode: "webhook", notified: true };
  } catch (cause: unknown) {
    const rawDetail = cause instanceof Error ? cause.message : String(cause);
    const sanitizedDetail = sanitizeSlackError(rawDetail, params.slackWebhookUrl);
    params.logger.warn(
      { errorMessage: sanitizedDetail, leadId: params.leadId, automationId: params.automation.id },
      "Slack webhook notification failed"
    );
    return { mode: "webhook", notified: false, error: sanitizedDetail };
  } finally {
    clearTimeout(timer);
  }
}

export interface LeadFormToCrmHandlerOptions {
  readonly slackWebhookUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export function createLeadFormToCrmHandler(
  options: LeadFormToCrmHandlerOptions = {}
): AutomationHandler {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  return {
    type: LEAD_TO_CRM_AUTOMATION_TYPE,

    async handle(
      ctx: AutomationExecutionContext
    ): Promise<Result<AutomationExecutionOutcome, Error>> {
      const normalized = validateAndNormalizeLeadPayload(ctx.event.payload);
      if (!normalized.ok) {
        insertAutomationRun(ctx.db, {
          automationId: ctx.automation.id,
          webhookEventId: ctx.event.id,
          leadId: null,
          status: "failed",
          minutesSaved: 0,
          slackNotified: false,
          details: { reason: "validation_error", message: normalized.error },
          ranAt: new Date().toISOString()
        });

        return ok({
          status: "failed",
          details: {
            reason: "validation_error",
            message: normalized.error,
            minutes_saved: 0
          }
        });
      }

      const leadData = normalized.value;
      const crmRes = insertLeadIfNotExists(ctx.db, {
        email: leadData.email,
        name: leadData.name,
        company: leadData.company,
        phone: leadData.phone,
        source: leadData.source,
        notes: leadData.notes,
        externalId: leadData.externalId,
        rawPayload: ctx.event.payload
      });
      if (!crmRes.ok) {
        insertAutomationRun(ctx.db, {
          automationId: ctx.automation.id,
          webhookEventId: ctx.event.id,
          leadId: null,
          status: "failed",
          minutesSaved: 0,
          slackNotified: false,
          details: { reason: "crm_write_error", message: crmRes.error.message },
          ranAt: new Date().toISOString()
        });
        return err(new Error(crmRes.error.message));
      }

      const { inserted, lead } = crmRes.value;
      if (!inserted) {
        const runRes = insertAutomationRun(ctx.db, {
          automationId: ctx.automation.id,
          webhookEventId: ctx.event.id,
          leadId: lead.id,
          status: "duplicate_skipped",
          minutesSaved: 0,
          slackNotified: false,
          details: { reason: "duplicate_email", email: lead.email },
          ranAt: new Date().toISOString()
        });

        return ok({
          status: "skipped",
          details: {
            reason: "duplicate_lead",
            lead_id: lead.id,
            email: lead.email,
            minutes_saved: 0,
            ...(runRes.ok ? { automation_run_id: runRes.value.id } : {})
          }
        });
      }

      const minutesSaved = resolveBaselineMinutesPerRun(ctx.db, ctx.automation);
      const slackUrl = resolveSlackWebhookUrl(ctx.automation, options.slackWebhookUrl);
      const slackOutcome = await sendSlackNotification({
        ...(slackUrl !== undefined ? { slackWebhookUrl: slackUrl } : {}),
        fetchImpl,
        logger: ctx.logger,
        leadId: lead.id,
        lead: leadData,
        automation: ctx.automation,
        minutesSaved
      });

      const runRes = insertAutomationRun(ctx.db, {
        automationId: ctx.automation.id,
        webhookEventId: ctx.event.id,
        leadId: lead.id,
        status: "executed",
        minutesSaved,
        slackNotified: slackOutcome.notified,
        details: {
          email: lead.email,
          company: lead.company,
          source: lead.source,
          slack_mode: slackOutcome.mode,
          ...(slackOutcome.error !== undefined ? { slack_error: slackOutcome.error } : {})
        },
        ranAt: new Date().toISOString()
      });

      if (!runRes.ok) {
        return err(new Error(runRes.error.message));
      }

      return ok({
        status: "executed",
        details: {
          lead_id: lead.id,
          email: lead.email,
          company: lead.company,
          automation_run_id: runRes.value.id,
          minutes_saved: minutesSaved,
          slack_mode: slackOutcome.mode,
          slack_notified: slackOutcome.notified,
          ...(slackOutcome.error !== undefined ? { slack_error: slackOutcome.error } : {})
        }
      });
    }
  };
}

export function registerBuiltInAutomationHandlers(
  registry: ReturnType<typeof createAutomationHandlerRegistry>,
  options: LeadFormToCrmHandlerOptions = {}
): AutomationHandlerRegistry {
  registry.register(createLeadFormToCrmHandler(options));
  return registry;
}

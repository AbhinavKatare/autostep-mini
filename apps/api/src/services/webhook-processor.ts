import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import type { Automation, WebhookEvent } from "../db/models.js";
import { listAutomations } from "../db/repositories/automations.repo.js";
import { markWebhookEventProcessed } from "../db/repositories/webhook-events.repo.js";
import type { Result } from "../result.js";
import { processGitHubWebhookPayload } from "./github-webhook-handler.js";

export interface AutomationExecutionContext {
  readonly db: Db;
  readonly logger: FastifyBaseLogger;
  readonly event: WebhookEvent;
  readonly automation: Automation;
}

export interface AutomationExecutionOutcome {
  readonly status: "executed" | "skipped" | "failed";
  readonly details?: Record<string, unknown>;
}

export interface AutomationHandler {
  readonly type: string;
  handle(ctx: AutomationExecutionContext): Promise<Result<AutomationExecutionOutcome, Error>>;
}

export interface AutomationHandlerRegistry {
  register(handler: AutomationHandler): void;
  get(type: string): AutomationHandler | undefined;
  listTypes(): readonly string[];
}

export function createAutomationHandlerRegistry(
  initialHandlers: readonly AutomationHandler[] = []
): AutomationHandlerRegistry {
  const handlers = new Map<string, AutomationHandler>();
  for (const handler of initialHandlers) {
    handlers.set(handler.type, handler);
  }

  return {
    register(handler: AutomationHandler): void {
      handlers.set(handler.type, handler);
    },
    get(type: string): AutomationHandler | undefined {
      return handlers.get(type);
    },
    listTypes(): readonly string[] {
      return Array.from(handlers.keys()).sort();
    }
  };
}

export interface WebhookEnqueueContext {
  readonly githubEventType?: string;
}

export interface WebhookProcessor {
  enqueue(event: WebhookEvent, context?: WebhookEnqueueContext): void;
  onIdle(): Promise<void>;
  readonly registry: AutomationHandlerRegistry;
}

export interface WebhookProcessorDependencies {
  readonly db: Db;
  readonly logger: FastifyBaseLogger;
  readonly registry?: AutomationHandlerRegistry;
}

function readOptionalNumberField(payload: unknown, key: string): number | undefined {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  const raw = (payload as Record<string, unknown>)[key];
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;
}

function readOptionalStringField(payload: unknown, key: string): string | undefined {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  const raw = (payload as Record<string, unknown>)[key];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

function automationMatchesEvent(automation: Automation, event: WebhookEvent): boolean {
  const targetId = readOptionalNumberField(event.payload, "automation_id");
  if (targetId !== undefined) {
    return automation.id === targetId;
  }

  const targetType = readOptionalStringField(event.payload, "automation_type");
  if (targetType !== undefined && automation.type !== targetType) {
    return false;
  }

  const configuredSource = automation.config["source"];
  if (typeof configuredSource === "string" && configuredSource !== event.source) {
    return false;
  }

  return true;
}

interface DispatchedAutomationResult {
  readonly automationId: number;
  readonly type: string;
  readonly status: "executed" | "skipped" | "failed" | "unregistered_handler";
  readonly details?: Record<string, unknown>;
  readonly error?: string;
}

async function dispatchAutomationsForEvent(
  event: WebhookEvent,
  deps: {
    readonly db: Db;
    readonly logger: FastifyBaseLogger;
    readonly registry: AutomationHandlerRegistry;
  }
): Promise<
  Result<
    { readonly dispatches: DispatchedAutomationResult[]; readonly hasMatching: boolean },
    Error
  >
> {
  const enabledRes = listAutomations(deps.db, { enabled: true });
  if (!enabledRes.ok) {
    return { ok: false, error: new Error(enabledRes.error.message) };
  }

  const matching = enabledRes.value.filter((automation) =>
    automationMatchesEvent(automation, event)
  );
  if (matching.length === 0) {
    return { ok: true, value: { dispatches: [], hasMatching: false } };
  }

  const dispatches: DispatchedAutomationResult[] = [];
  for (const automation of matching) {
    const handler = deps.registry.get(automation.type);
    if (handler === undefined) {
      dispatches.push({
        automationId: automation.id,
        type: automation.type,
        status: "unregistered_handler"
      });
      continue;
    }

    try {
      const outcome = await handler.handle({
        db: deps.db,
        logger: deps.logger,
        event,
        automation
      });
      if (!outcome.ok) {
        dispatches.push({
          automationId: automation.id,
          type: automation.type,
          status: "failed",
          error: outcome.error.message
        });
        continue;
      }

      dispatches.push({
        automationId: automation.id,
        type: automation.type,
        status: outcome.value.status,
        ...(outcome.value.details !== undefined ? { details: outcome.value.details } : {})
      });
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : String(cause);
      dispatches.push({
        automationId: automation.id,
        type: automation.type,
        status: "failed",
        error: message
      });
    }
  }

  return { ok: true, value: { dispatches, hasMatching: true } };
}

async function processSingleEvent(
  event: WebhookEvent,
  deps: {
    readonly db: Db;
    readonly logger: FastifyBaseLogger;
    readonly registry: AutomationHandlerRegistry;
  },
  context?: WebhookEnqueueContext
): Promise<void> {
  if (event.source === "github") {
    const githubOutcome = processGitHubWebhookPayload({
      db: deps.db,
      logger: deps.logger,
      event,
      ...(context?.githubEventType !== undefined
        ? { githubEventType: context.githubEventType }
        : {})
    });

    if (githubOutcome["status"] === "handled") {
      const dispatchedRes = await dispatchAutomationsForEvent(event, deps);
      if (dispatchedRes.ok && dispatchedRes.value.hasMatching) {
        markWebhookEventProcessed(deps.db, event.id, {
          ...githubOutcome,
          dispatchedCount: dispatchedRes.value.dispatches.length,
          dispatches: dispatchedRes.value.dispatches
        });
        return;
      }
    }

    markWebhookEventProcessed(deps.db, event.id, githubOutcome);
    return;
  }

  const dispatchedRes = await dispatchAutomationsForEvent(event, deps);
  if (!dispatchedRes.ok) {
    deps.logger.error(
      { err: dispatchedRes.error, eventId: event.id },
      "Failed loading enabled automations for webhook dispatch"
    );
    markWebhookEventProcessed(deps.db, event.id, {
      status: "failed",
      error: dispatchedRes.error.message
    });
    return;
  }

  if (!dispatchedRes.value.hasMatching) {
    markWebhookEventProcessed(deps.db, event.id, {
      status: "no_matching_automations",
      dispatchedCount: 0,
      registeredTypes: deps.registry.listTypes()
    });
    return;
  }

  markWebhookEventProcessed(deps.db, event.id, {
    status: "processed",
    dispatchedCount: dispatchedRes.value.dispatches.length,
    dispatches: dispatchedRes.value.dispatches
  });
}

interface QueuedWebhookJob {
  readonly event: WebhookEvent;
  readonly context?: WebhookEnqueueContext;
}

export function createWebhookProcessor(deps: WebhookProcessorDependencies): WebhookProcessor {
  const registry = deps.registry ?? createAutomationHandlerRegistry();
  const queue: QueuedWebhookJob[] = [];
  let activeDrainPromise: Promise<void> | null = null;

  async function drainQueue(): Promise<void> {
    while (queue.length > 0) {
      const job = queue.shift();
      if (job === undefined) {
        continue;
      }
      await processSingleEvent(
        job.event,
        {
          db: deps.db,
          logger: deps.logger,
          registry
        },
        job.context
      );
    }
  }

  function scheduleDrain(): void {
    if (activeDrainPromise !== null) {
      return;
    }
    activeDrainPromise = new Promise<void>((resolve) => {
      setImmediate(() => {
        void drainQueue().finally(() => {
          activeDrainPromise = null;
          if (queue.length > 0) {
            scheduleDrain();
          }
          resolve();
        });
      });
    });
  }

  return {
    registry,
    enqueue(event: WebhookEvent, context?: WebhookEnqueueContext): void {
      queue.push({
        event,
        ...(context !== undefined ? { context } : {})
      });
      scheduleDrain();
    },
    async onIdle(): Promise<void> {
      while (activeDrainPromise !== null || queue.length > 0) {
        if (activeDrainPromise !== null) {
          await activeDrainPromise;
        } else {
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
        }
      }
    }
  };
}

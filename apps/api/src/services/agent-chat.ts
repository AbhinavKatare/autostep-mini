import { executeSharedTool, toOpenAiTools, type AutostepToolsBackend } from "@autostep-mini/tools";
import type { FastifyBaseLogger } from "fastify";
import {
  createGroqLlmClient,
  DEFAULT_GROQ_MODEL,
  type GroqSdkLike,
  type LlmChatMessage,
  type LlmClient
} from "../llm/client.js";
import { err, ok, type Result } from "../result.js";
import { AgentSessionStore, type AgentConversationMessage } from "./agent-memory.js";
import { loadPromptTemplate, PROMPTS_DIR } from "./prompt-loader.js";

export const DEFAULT_AGENT_MAX_ITERATIONS = 6;
export const DEFAULT_AGENT_REQUEST_TIMEOUT_MS = 60_000;
export const AGENT_SYSTEM_PROMPT_FILE = "agent-analyst.v1.system.txt";

export type AgentSseEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_call_started";
      readonly id: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
    }
  | {
      readonly type: "tool_call_result";
      readonly id: string;
      readonly name: string;
      readonly is_error: boolean;
      readonly summary: string;
    }
  | {
      readonly type: "done";
      readonly session_id: string;
      readonly iterations: number;
      readonly max_iterations_reached: boolean;
      readonly stop_reason: string;
      readonly tool_calls_count: number;
    }
  | {
      readonly type: "error";
      readonly code: string;
      readonly message: string;
    };

export interface AgentChatService {
  readonly isConfigured: boolean;
  readonly sessionStore: AgentSessionStore;
  runChat(params: {
    readonly message: string;
    readonly sessionId: string;
    readonly signal?: AbortSignal;
    readonly onEvent: (event: AgentSseEvent) => void;
  }): Promise<Result<void, Error>>;
}

export interface CreateAgentChatServiceOptions {
  readonly backend: AutostepToolsBackend;
  readonly llmClient?: LlmClient;
  readonly model?: string;
  readonly apiKey?: string;
  readonly sdkClient?: GroqSdkLike;
  readonly cacheDir?: string;
  readonly logger?: FastifyBaseLogger;
  readonly promptsDir?: string;
  readonly maxIterations?: number;
  readonly maxTokens?: number;
  readonly requestTimeoutMs?: number;
  readonly sessionStore?: AgentSessionStore;
}

interface TimedSignal {
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  readonly dispose: () => void;
}

function createTimedSignal(parent: AbortSignal | undefined, timeoutMs: number): TimedSignal {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = (): void => {
    controller.abort();
  };
  parent?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    }
  };
}

function readStatusCode(error: Error): number | undefined {
  const status = (error as { readonly status?: unknown }).status;
  if (typeof status === "number") {
    return status;
  }
  const statusCode = (error as { readonly statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : undefined;
}

function buildFriendlyLlmError(
  error: Error,
  timedOut: boolean
): { readonly code: string; readonly message: string } {
  const status = readStatusCode(error);

  if (
    timedOut ||
    error.name === "TimeoutError" ||
    /timed out|timeout|ETIMEDOUT/i.test(error.message)
  ) {
    return {
      code: "LLM_TIMEOUT",
      message: "The AI model took too long to respond. Please try again in a moment."
    };
  }

  if (status === 429 || /rate limit|too many requests/i.test(error.message)) {
    return {
      code: "LLM_RATE_LIMITED",
      message: "The AI model is rate-limited right now. Please wait a few seconds and try again."
    };
  }

  if (status === 401 || status === 403) {
    return {
      code: "LLM_AUTH_ERROR",
      message: "The AI model rejected the configured credentials. Please check GROQ_API_KEY."
    };
  }

  return {
    code: "LLM_ERROR",
    message: "The AI model is temporarily unavailable. Please try again."
  };
}

function buildMaxIterationsNotice(summaries: readonly string[], maxIterations: number): string {
  const tail = summaries.slice(-3);
  const details = tail.length > 0 ? ` Latest findings: ${tail.join(" | ")}` : "";
  return `\n\n[Reached maximum tool-use iteration limit (${maxIterations}).${details}]`;
}

export function createAgentChatService(options: CreateAgentChatServiceOptions): AgentChatService {
  const maxIterations = Math.max(1, options.maxIterations ?? DEFAULT_AGENT_MAX_ITERATIONS);
  const maxTokens = options.maxTokens ?? 2048;
  const requestTimeoutMs = Math.max(
    1_000,
    options.requestTimeoutMs ?? DEFAULT_AGENT_REQUEST_TIMEOUT_MS
  );
  const promptsDir = options.promptsDir ?? PROMPTS_DIR;
  const sessionStore = options.sessionStore ?? new AgentSessionStore();

  const llmClient: LlmClient =
    options.llmClient ??
    createGroqLlmClient({
      model: options.model ?? DEFAULT_GROQ_MODEL,
      ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
      ...(options.sdkClient !== undefined ? { sdkClient: options.sdkClient } : {}),
      ...(options.cacheDir !== undefined ? { cacheDir: options.cacheDir } : {}),
      ...(options.logger !== undefined ? { logger: options.logger } : {})
    });

  let cachedSystemPrompt: string | undefined;

  async function resolveSystemPrompt(): Promise<Result<string, Error>> {
    if (cachedSystemPrompt !== undefined) {
      return ok(cachedSystemPrompt);
    }
    const loaded = await loadPromptTemplate(AGENT_SYSTEM_PROMPT_FILE, promptsDir);
    if (!loaded.ok) {
      return loaded;
    }
    cachedSystemPrompt = loaded.value.trim();
    return ok(cachedSystemPrompt);
  }

  return {
    isConfigured: llmClient.isConfigured,
    sessionStore,

    async runChat({ message, sessionId, signal, onEvent }): Promise<Result<void, Error>> {
      if (!llmClient.isConfigured) {
        return err(new Error("GROQ_API_KEY is not configured; cannot run automation analyst chat"));
      }

      const systemPromptRes = await resolveSystemPrompt();
      if (!systemPromptRes.ok) {
        return systemPromptRes;
      }

      const openAiTools = toOpenAiTools();
      const priorMessages = sessionStore.getMessages(sessionId);
      const conversationTurns: AgentConversationMessage[] = [
        ...priorMessages,
        { role: "user", content: message }
      ];

      let totalToolCalls = 0;

      for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
        if (signal?.aborted) {
          return ok(undefined);
        }

        const requestMessages: LlmChatMessage[] = [
          { role: "system", content: systemPromptRes.value },
          ...conversationTurns
        ];

        const timed = createTimedSignal(signal, requestTimeoutMs);
        let llmRes: Awaited<ReturnType<LlmClient["chatWithTools"]>>;
        try {
          llmRes = await llmClient.chatWithTools(requestMessages, openAiTools, {
            maxTokens,
            signal: timed.signal,
            onTextDelta: (delta) => {
              if (!timed.signal.aborted && delta.length > 0) {
                onEvent({ type: "text_delta", text: delta });
              }
            }
          });
        } finally {
          timed.dispose();
        }

        if (signal?.aborted) {
          return ok(undefined);
        }

        if (!llmRes.ok) {
          const friendly = buildFriendlyLlmError(llmRes.error, timed.timedOut());
          options.logger?.error(
            {
              sessionId,
              iteration,
              code: friendly.code,
              reason: llmRes.error.message
            },
            "Agent Groq chat call failed"
          );
          onEvent({ type: "error", code: friendly.code, message: friendly.message });
          return ok(undefined);
        }

        const turn = llmRes.value;

        conversationTurns.push({
          role: "assistant",
          content: turn.content.length > 0 ? turn.content : null,
          ...(turn.toolCalls.length > 0
            ? {
                tool_calls: turn.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function" as const,
                  function: {
                    name: call.name,
                    arguments: call.rawArguments || JSON.stringify(call.inputObject)
                  }
                }))
              }
            : {})
        });

        if (turn.toolCalls.length === 0) {
          sessionStore.saveMessages(sessionId, conversationTurns);
          onEvent({
            type: "done",
            session_id: sessionId,
            iterations: iteration,
            max_iterations_reached: false,
            stop_reason: turn.finishReason,
            tool_calls_count: totalToolCalls
          });
          return ok(undefined);
        }

        const iterationSummaries: string[] = [];

        for (const call of turn.toolCalls) {
          if (signal?.aborted) {
            return ok(undefined);
          }

          totalToolCalls += 1;
          onEvent({
            type: "tool_call_started",
            id: call.id,
            name: call.name,
            args: call.inputObject
          });

          const outcome =
            call.parseError !== undefined
              ? {
                  isError: true,
                  summary: `Error in ${call.name}: ${call.parseError}`,
                  data: {
                    error: {
                      tool: call.name,
                      kind: "validation",
                      message: call.parseError
                    }
                  }
                }
              : await executeSharedTool(call.name, call.inputObject, options.backend, {
                  allowWriteTools: false
                });

          iterationSummaries.push(outcome.summary);
          onEvent({
            type: "tool_call_result",
            id: call.id,
            name: call.name,
            is_error: outcome.isError,
            summary: outcome.summary
          });

          conversationTurns.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify({
              summary: outcome.summary,
              is_error: outcome.isError,
              ...outcome.data
            })
          });
        }

        if (iteration === maxIterations) {
          const notice = buildMaxIterationsNotice(iterationSummaries, maxIterations);
          onEvent({ type: "text_delta", text: notice });
          conversationTurns.push({ role: "assistant", content: notice.trim() });
          sessionStore.saveMessages(sessionId, conversationTurns);
          onEvent({
            type: "done",
            session_id: sessionId,
            iterations: iteration,
            max_iterations_reached: true,
            stop_reason: "max_iterations",
            tool_calls_count: totalToolCalls
          });
          return ok(undefined);
        }
      }

      return ok(undefined);
    }
  };
}

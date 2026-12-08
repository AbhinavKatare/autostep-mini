import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import Groq from "groq-sdk";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParamsBase,
  ChatCompletionMessageParam,
  ChatCompletionTool
} from "groq-sdk/resources/chat/completions.js";
import type { z } from "zod";
import { err, ok, type Result } from "../result.js";

export const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";
export const DEFAULT_MAX_CONCURRENT_LLM_CALLS = 2;
export const DEFAULT_RATE_LIMIT_RETRIES = 3;
export const DEFAULT_BACKOFF_BASE_MS = 400;

export interface LlmToolCallPayload {
  readonly id: string;
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

export type LlmChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: readonly LlmToolCallPayload[];
    }
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly content: string;
    };

export interface LlmToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export interface ParsedLlmToolCall {
  readonly id: string;
  readonly name: string;
  readonly rawArguments: string;
  readonly inputObject: Record<string, unknown>;
  readonly parseError?: string;
}

export interface ChatJsonResult<T> {
  readonly data: T;
  readonly retried: boolean;
  readonly cached: boolean;
  readonly model: string;
  readonly promptHash: string;
}

export interface ChatWithToolsResult {
  readonly content: string;
  readonly toolCalls: readonly ParsedLlmToolCall[];
  readonly finishReason: string;
  readonly cached: boolean;
  readonly model: string;
  readonly promptHash: string;
}

export interface LlmLastCallStatus {
  readonly ok: boolean;
  readonly at: string;
  readonly model: string;
}

export interface ChatJsonOptions {
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly cache?: boolean;
  readonly buildRetryPrompt?: (validationError: string, previousOutput: string) => string;
}

export interface ChatWithToolsOptions {
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly cache?: boolean;
  readonly onTextDelta?: (delta: string) => void;
}

export interface GroqSdkLike {
  readonly chat: {
    readonly completions: {
      create(
        body: ChatCompletionCreateParamsBase,
        options?: { readonly signal?: AbortSignal }
      ): Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>>;
    };
  };
}

export interface CreateGroqLlmClientOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly sdkClient?: GroqSdkLike;
  readonly logger?: FastifyBaseLogger;
  readonly cacheDir?: string;
  readonly maxConcurrent?: number;
  readonly maxRetries?: number;
  readonly backoffBaseMs?: number;
  readonly sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly randomImpl?: () => number;
}

export interface LlmClient {
  readonly isConfigured: boolean;
  readonly model: string;
  chatJson<T>(
    messages: readonly LlmChatMessage[],
    zodSchema: z.ZodType<T>,
    options?: ChatJsonOptions
  ): Promise<Result<ChatJsonResult<T>, Error>>;
  chatWithTools(
    messages: readonly LlmChatMessage[],
    tools: readonly LlmToolDefinition[],
    options?: ChatWithToolsOptions
  ): Promise<Result<ChatWithToolsResult, Error>>;
  /** Most recent completed provider request (optional for lightweight test doubles). */
  readonly getLastCall?: () => LlmLastCallStatus | null;
}

function scrubSecrets(text: string, apiKey?: string): string {
  let sanitized = text.replace(/gsk_[A-Za-z0-9_-]{8,}/g, "[REDACTED_GROQ_KEY]");
  if (apiKey !== undefined && apiKey.trim().length > 0) {
    sanitized = sanitized.split(apiKey.trim()).join("[REDACTED_GROQ_KEY]");
  }
  return sanitized;
}

function computePromptHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      rejectPromise(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractStatusCode(cause: unknown): number | undefined {
  if (typeof cause !== "object" || cause === null) {
    return undefined;
  }
  const rec = cause as { readonly status?: unknown; readonly statusCode?: unknown };
  if (typeof rec.status === "number") {
    return rec.status;
  }
  if (typeof rec.statusCode === "number") {
    return rec.statusCode;
  }
  return undefined;
}

function extractRetryAfterMs(cause: unknown): number | undefined {
  if (typeof cause !== "object" || cause === null) {
    return undefined;
  }
  const headers = (cause as { readonly headers?: unknown }).headers;
  if (typeof headers !== "object" || headers === null) {
    return undefined;
  }

  let rawRetryAfter: string | null | undefined;
  if ("get" in headers && typeof (headers as { get?: unknown }).get === "function") {
    rawRetryAfter = (headers as { get(name: string): string | null }).get("retry-after");
  } else {
    const val = (headers as Record<string, unknown>)["retry-after"];
    rawRetryAfter = typeof val === "string" ? val : undefined;
  }

  if (!rawRetryAfter) {
    return undefined;
  }
  const seconds = Number(rawRetryAfter);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1_000, 30_000);
  }
  return undefined;
}

function isRetryableLlmError(cause: unknown): boolean {
  const status = extractStatusCode(cause);
  if (status !== undefined) {
    return status === 429 || (status >= 500 && status < 600);
  }
  if (typeof cause === "object" && cause !== null) {
    const name = (cause as { readonly name?: unknown }).name;
    if (name === "APIConnectionError" || name === "APIConnectionTimeoutError") {
      return true;
    }
  }
  return false;
}

function isAbortError(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  if (typeof cause === "object" && cause !== null) {
    const name = (cause as { readonly name?: unknown }).name;
    return name === "AbortError" || name === "APIUserAbortError";
  }
  return false;
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolveWaiter, rejectWaiter) => {
        const entry = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolveWaiter();
        };
        const onAbort = (): void => {
          const idx = this.waiters.indexOf(entry);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
          }
          rejectWaiter(new DOMException("Aborted", "AbortError"));
        };
        this.waiters.push(entry);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }

    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next !== undefined) {
        next();
      }
    }
  }
}

function stripOptionalCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenceMatch !== null && fenceMatch[1] !== undefined) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function parseStrictJsonWithSchema<T>(rawText: string, zodSchema: z.ZodType<T>): Result<T, string> {
  const cleaned = stripOptionalCodeFences(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(`Invalid JSON syntax: ${detail}`);
  }

  const validated = zodSchema.safeParse(parsedJson);
  if (!validated.success) {
    const issues = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    return err(`JSON schema validation failed: ${issues}`);
  }

  return ok(validated.data);
}

function parseToolCallArguments(
  rawArgs: string,
  toolName: string
): {
  readonly obj: Record<string, unknown>;
  readonly parseError?: string;
} {
  const trimmed = rawArgs.trim();
  if (trimmed.length === 0) {
    return { obj: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { obj: parsed as Record<string, unknown> };
    }
    return {
      obj: {},
      parseError: `Arguments for tool "${toolName}" must decode to a JSON object.`
    };
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      obj: {},
      parseError: `Malformed JSON arguments for tool "${toolName}": ${detail}`
    };
  }
}

function toGroqMessages(messages: readonly LlmChatMessage[]): ChatCompletionMessageParam[] {
  return messages.map((msg): ChatCompletionMessageParam => {
    if (msg.role === "system") {
      return { role: "system", content: msg.content };
    }
    if (msg.role === "user") {
      return { role: "user", content: msg.content };
    }
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.tool_call_id,
        content: msg.content
      };
    }
    return {
      role: "assistant",
      content: msg.content,
      ...(msg.tool_calls !== undefined && msg.tool_calls.length > 0
        ? {
            tool_calls: msg.tool_calls.map((tc) => ({
              id: tc.id,
              type: "function" as const,
              function: {
                name: tc.function.name,
                arguments: tc.function.arguments
              }
            }))
          }
        : {})
    };
  });
}

function toGroqTools(tools: readonly LlmToolDefinition[]): ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters
    }
  }));
}

function isAsyncIterable(value: unknown): value is AsyncIterable<ChatCompletionChunk> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === "function"
  );
}

async function readDiskCache<T>(cacheDir: string | undefined, key: string): Promise<T | undefined> {
  if (cacheDir === undefined) {
    return undefined;
  }
  try {
    const raw = await readFile(resolve(cacheDir, `${key}.json`), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function writeDiskCache(
  cacheDir: string | undefined,
  key: string,
  value: unknown
): Promise<void> {
  if (cacheDir === undefined) {
    return;
  }
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(resolve(cacheDir, `${key}.json`), JSON.stringify(value), "utf8");
  } catch {
    // Disk cache failures must never break LLM execution
  }
}

export function createGroqLlmClient(options: CreateGroqLlmClientOptions): LlmClient {
  const model = options.model?.trim() || DEFAULT_GROQ_MODEL;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_LLM_CALLS);
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_RATE_LIMIT_RETRIES);
  const backoffBaseMs = Math.max(1, options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS);
  const sleepFn = options.sleepImpl ?? defaultSleep;
  const randomFn = options.randomImpl ?? Math.random;
  const semaphore = new ConcurrencySemaphore(maxConcurrent);
  let lastCall: LlmLastCallStatus | null = null;

  function recordLastCall(ok: boolean): void {
    lastCall = { ok, at: new Date().toISOString(), model };
  }

  const trimmedApiKey = options.apiKey?.trim();
  const sdk: GroqSdkLike | undefined =
    options.sdkClient ??
    (trimmedApiKey !== undefined && trimmedApiKey.length > 0
      ? (new Groq({ apiKey: trimmedApiKey, maxRetries: 0 }) as unknown as GroqSdkLike)
      : undefined);

  async function callWithLimitAndBackoff<T>(
    promptHash: string,
    signal: AbortSignal | undefined,
    invoke: () => Promise<T>
  ): Promise<T> {
    return semaphore.run(signal, async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const value = await invoke();
          recordLastCall(true);
          return value;
        } catch (cause: unknown) {
          if (isAbortError(cause, signal)) {
            throw cause;
          }

          const retryable = isRetryableLlmError(cause);
          if (!retryable || attempt >= maxRetries) {
            recordLastCall(false);
            const rawMessage = cause instanceof Error ? cause.message : String(cause);
            const cleanMessage = scrubSecrets(rawMessage, trimmedApiKey);
            if (cause instanceof Error) {
              cause.message = cleanMessage;
              throw cause;
            }
            throw new Error(cleanMessage);
          }

          const statusCode = extractStatusCode(cause);
          const retryAfterMs = extractRetryAfterMs(cause);
          const jitter = Math.floor(randomFn() * Math.max(10, backoffBaseMs * 0.25));
          const delayMs = retryAfterMs ?? backoffBaseMs * Math.pow(2, attempt) + jitter;

          options.logger?.warn(
            {
              model,
              promptHash: promptHash.slice(0, 12),
              statusCode,
              attempt: attempt + 1,
              delayMs
            },
            "Groq transient error; backing off before retry"
          );

          await sleepFn(delayMs, signal);
        }
      }
    });
  }

  return {
    isConfigured: sdk !== undefined,
    model,
    getLastCall: () => lastCall,

    async chatJson<T>(
      messages: readonly LlmChatMessage[],
      zodSchema: z.ZodType<T>,
      callOptions?: ChatJsonOptions
    ): Promise<Result<ChatJsonResult<T>, Error>> {
      if (sdk === undefined) {
        return err(new Error("GROQ_API_KEY is not configured"));
      }

      const temperature = callOptions?.temperature ?? 0;
      const maxTokens = callOptions?.maxTokens ?? 768;
      const useCache = callOptions?.cache !== false;
      const promptHash = computePromptHash({
        kind: "json",
        model,
        temperature,
        messages
      });

      if (useCache) {
        const cachedRaw = await readDiskCache<{ readonly data?: unknown }>(
          options.cacheDir,
          promptHash
        );
        if (cachedRaw !== undefined && cachedRaw.data !== undefined) {
          const validatedCache = zodSchema.safeParse(cachedRaw.data);
          if (validatedCache.success) {
            return ok({
              data: validatedCache.data,
              retried: false,
              cached: true,
              model,
              promptHash
            });
          }
        }
      }

      const requestTextOnce = async (
        attemptMessages: readonly LlmChatMessage[]
      ): Promise<string> => {
        const response = await callWithLimitAndBackoff(
          promptHash,
          callOptions?.signal,
          async () => {
            const created = await sdk.chat.completions.create(
              {
                model,
                messages: toGroqMessages(attemptMessages),
                max_tokens: maxTokens,
                temperature,
                response_format: { type: "json_object" },
                stream: false
              },
              callOptions?.signal !== undefined ? { signal: callOptions.signal } : undefined
            );
            return created;
          }
        );

        if (isAsyncIterable(response)) {
          let collected = "";
          for await (const chunk of response) {
            const delta = chunk.choices[0]?.delta?.content;
            if (typeof delta === "string") {
              collected += delta;
            }
          }
          return collected;
        }

        return response.choices[0]?.message?.content ?? "";
      };

      let firstRawOutput: string;
      try {
        firstRawOutput = await requestTextOnce(messages);
      } catch (cause: unknown) {
        const detail = scrubSecrets(
          cause instanceof Error ? cause.message : String(cause),
          trimmedApiKey
        );
        return err(new Error(detail));
      }

      const firstParsed = parseStrictJsonWithSchema(firstRawOutput, zodSchema);
      if (firstParsed.ok) {
        if (useCache) {
          await writeDiskCache(options.cacheDir, promptHash, { data: firstParsed.value });
        }
        return ok({
          data: firstParsed.value,
          retried: false,
          cached: false,
          model,
          promptHash
        });
      }

      options.logger?.warn(
        { promptHash: promptHash.slice(0, 12), model, reason: firstParsed.error },
        "Malformed JSON from Groq on first attempt; retrying once"
      );

      const retryPrompt =
        callOptions?.buildRetryPrompt?.(firstParsed.error, firstRawOutput) ??
        `Your previous response was not valid JSON matching the required schema (${firstParsed.error}). Reply with strict JSON ONLY.`;

      const retryMessages: LlmChatMessage[] = [
        ...messages,
        { role: "assistant", content: firstRawOutput },
        { role: "user", content: retryPrompt }
      ];

      let retryRawOutput: string;
      try {
        retryRawOutput = await requestTextOnce(retryMessages);
      } catch (cause: unknown) {
        const detail = scrubSecrets(
          cause instanceof Error ? cause.message : String(cause),
          trimmedApiKey
        );
        return err(new Error(`Retry failed: ${detail}`));
      }

      const retryParsed = parseStrictJsonWithSchema(retryRawOutput, zodSchema);
      if (!retryParsed.ok) {
        return err(new Error(retryParsed.error));
      }

      if (useCache) {
        await writeDiskCache(options.cacheDir, promptHash, { data: retryParsed.value });
      }
      return ok({
        data: retryParsed.value,
        retried: true,
        cached: false,
        model,
        promptHash
      });
    },

    async chatWithTools(
      messages: readonly LlmChatMessage[],
      tools: readonly LlmToolDefinition[],
      callOptions?: ChatWithToolsOptions
    ): Promise<Result<ChatWithToolsResult, Error>> {
      if (sdk === undefined) {
        return err(new Error("GROQ_API_KEY is not configured"));
      }

      const temperature = callOptions?.temperature ?? 0;
      const maxTokens = callOptions?.maxTokens ?? 2048;
      const useCache = callOptions?.cache !== false;
      const promptHash = computePromptHash({
        kind: "tools",
        model,
        temperature,
        messages,
        tools
      });

      if (useCache) {
        const cached = await readDiskCache<{
          readonly content?: unknown;
          readonly finishReason?: unknown;
          readonly toolCalls?: readonly {
            readonly id?: unknown;
            readonly name?: unknown;
            readonly rawArguments?: unknown;
          }[];
        }>(options.cacheDir, promptHash);

        if (cached !== undefined && typeof cached.content === "string") {
          const cachedCalls: ParsedLlmToolCall[] = (cached.toolCalls ?? []).flatMap((item) => {
            if (typeof item.id !== "string" || typeof item.name !== "string") {
              return [];
            }
            const rawArgs = typeof item.rawArguments === "string" ? item.rawArguments : "{}";
            const parsed = parseToolCallArguments(rawArgs, item.name);
            return [
              {
                id: item.id,
                name: item.name,
                rawArguments: rawArgs,
                inputObject: parsed.obj,
                ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {})
              }
            ];
          });

          if (cached.content.length > 0) {
            callOptions?.onTextDelta?.(cached.content);
          }

          return ok({
            content: cached.content,
            toolCalls: cachedCalls,
            finishReason: typeof cached.finishReason === "string" ? cached.finishReason : "stop",
            cached: true,
            model,
            promptHash
          });
        }
      }

      const wantStream = callOptions?.onTextDelta !== undefined;
      const groqTools = toGroqTools(tools);

      try {
        const response = await callWithLimitAndBackoff(
          promptHash,
          callOptions?.signal,
          async () => {
            return sdk.chat.completions.create(
              {
                model,
                messages: toGroqMessages(messages),
                ...(groqTools.length > 0 ? { tools: groqTools, tool_choice: "auto" } : {}),
                max_tokens: maxTokens,
                temperature,
                stream: wantStream
              },
              callOptions?.signal !== undefined ? { signal: callOptions.signal } : undefined
            );
          }
        );

        let fullText = "";
        let finishReason = "stop";
        const rawToolCalls: Array<{
          id: string;
          name: string;
          rawArguments: string;
        }> = [];

        if (isAsyncIterable(response)) {
          const byIndex = new Map<number, { id: string; name: string; rawArguments: string }>();

          for await (const chunk of response) {
            if (callOptions?.signal?.aborted) {
              throw new DOMException("Aborted", "AbortError");
            }
            const choice = chunk.choices[0];
            if (choice === undefined) {
              continue;
            }
            if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
              finishReason = choice.finish_reason;
            }
            const deltaText = choice.delta?.content;
            if (typeof deltaText === "string" && deltaText.length > 0) {
              fullText += deltaText;
              callOptions?.onTextDelta?.(deltaText);
            }
            for (const tcDelta of choice.delta?.tool_calls ?? []) {
              const existing = byIndex.get(tcDelta.index) ?? {
                id: "",
                name: "",
                rawArguments: ""
              };
              if (typeof tcDelta.id === "string" && tcDelta.id.length > 0) {
                existing.id = tcDelta.id;
              }
              if (typeof tcDelta.function?.name === "string" && tcDelta.function.name.length > 0) {
                existing.name += tcDelta.function.name;
              }
              if (typeof tcDelta.function?.arguments === "string") {
                existing.rawArguments += tcDelta.function.arguments;
              }
              byIndex.set(tcDelta.index, existing);
            }
          }

          const orderedIndices = [...byIndex.keys()].sort((a, b) => a - b);
          for (const idx of orderedIndices) {
            const entry = byIndex.get(idx);
            if (entry !== undefined && entry.name.length > 0) {
              rawToolCalls.push({
                id: entry.id || `call_${idx + 1}`,
                name: entry.name,
                rawArguments: entry.rawArguments
              });
            }
          }
        } else {
          const choice = response.choices[0];
          finishReason = choice?.finish_reason ?? "stop";
          const contentText = choice?.message?.content ?? "";
          if (contentText.length > 0) {
            fullText = contentText;
            callOptions?.onTextDelta?.(contentText);
          }
          for (const tc of choice?.message?.tool_calls ?? []) {
            rawToolCalls.push({
              id: tc.id,
              name: tc.function.name,
              rawArguments: tc.function.arguments
            });
          }
        }

        const parsedToolCalls: ParsedLlmToolCall[] = rawToolCalls.map((tc) => {
          const parsed = parseToolCallArguments(tc.rawArguments, tc.name);
          return {
            id: tc.id,
            name: tc.name,
            rawArguments: tc.rawArguments,
            inputObject: parsed.obj,
            ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {})
          };
        });

        if (useCache) {
          await writeDiskCache(options.cacheDir, promptHash, {
            content: fullText,
            finishReason,
            toolCalls: rawToolCalls
          });
        }

        return ok({
          content: fullText,
          toolCalls: parsedToolCalls,
          finishReason,
          cached: false,
          model,
          promptHash
        });
      } catch (cause: unknown) {
        if (isAbortError(cause, callOptions?.signal)) {
          return err(cause instanceof Error ? cause : new Error("Aborted"));
        }
        const detail = scrubSecrets(
          cause instanceof Error ? cause.message : String(cause),
          trimmedApiKey
        );
        return err(new Error(detail));
      }
    }
  };
}

import { z } from "zod";
import { err, ok, type Result } from "../result.js";

export type MlClientErrorKind =
  "invalid_input" | "timeout" | "network" | "http_error" | "invalid_response";

export interface MlClientError {
  readonly kind: MlClientErrorKind;
  readonly message: string;
  readonly statusCode?: number;
  readonly cause?: unknown;
}

function mlErr(
  kind: MlClientErrorKind,
  message: string,
  extra?: { readonly statusCode?: number; readonly cause?: unknown }
): MlClientError {
  return {
    kind,
    message,
    ...(extra?.statusCode !== undefined ? { statusCode: extra.statusCode } : {}),
    ...(extra?.cause !== undefined ? { cause: extra.cause } : {})
  };
}

const RawEmbedResponseSchema = z.object({
  embeddings: z.array(z.array(z.number().finite()).min(1)),
  model: z.string().min(1),
  dimension: z.number().int().positive()
});

const RawClusterGroupSchema = z.object({
  cluster_id: z.number().int().nonnegative(),
  size: z.number().int().min(2),
  ids: z.array(z.string().min(1)).min(2),
  representative_ids: z.array(z.string().min(1)).min(1)
});

const RawClusterResponseSchema = z.object({
  clusters: z.array(RawClusterGroupSchema),
  noise: z.array(z.string().min(1)),
  distance_threshold: z.number().positive(),
  min_cluster_size: z.number().int().min(2)
});

export interface MlEmbedInput {
  readonly texts: readonly string[];
  readonly batchSize?: number;
}

export interface MlEmbedResult {
  readonly embeddings: readonly Float32Array[];
  readonly model: string;
  readonly dimension: number;
}

export interface MlClusterInput {
  readonly ids: readonly string[];
  readonly embeddings: readonly (readonly number[] | Float32Array)[];
  readonly distanceThreshold?: number;
  readonly minClusterSize?: number;
}

export interface MlClusterGroup {
  readonly clusterId: number;
  readonly size: number;
  readonly ids: readonly string[];
  readonly representativeIds: readonly string[];
}

export interface MlClusterResult {
  readonly clusters: readonly MlClusterGroup[];
  readonly noise: readonly string[];
  readonly distanceThreshold: number;
  readonly minClusterSize: number;
}

export interface MlClient {
  embed(input: MlEmbedInput): Promise<Result<MlEmbedResult, MlClientError>>;
  cluster(input: MlClusterInput): Promise<Result<MlClusterResult, MlClientError>>;
}

export interface MlClientOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 200;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isAbortLikeError(cause: unknown, timedOut: boolean): boolean {
  if (timedOut) {
    return true;
  }
  if (typeof cause === "object" && cause !== null) {
    const name = (cause as { readonly name?: unknown }).name;
    return name === "AbortError" || name === "TimeoutError";
  }
  return false;
}

function isRetryableStatus(statusCode: number): boolean {
  return statusCode === 429 || statusCode >= 500;
}

interface AttemptOutcome<T> {
  readonly result: Result<T, MlClientError>;
  readonly retryable: boolean;
}

async function postJsonOnce<T>(
  url: string,
  payload: unknown,
  schema: z.ZodType<T>,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<AttemptOutcome<T>> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (cause: unknown) {
    clearTimeout(timer);
    if (isAbortLikeError(cause, timedOut)) {
      return {
        result: err(
          mlErr("timeout", `ML service request to ${url} timed out after ${timeoutMs}ms`, {
            cause
          })
        ),
        retryable: true
      };
    }
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      result: err(mlErr("network", `Failed to reach ML service at ${url}: ${detail}`, { cause })),
      retryable: true
    };
  }

  let rawText: string;
  try {
    rawText = await response.text();
  } catch (cause: unknown) {
    clearTimeout(timer);
    if (isAbortLikeError(cause, timedOut)) {
      return {
        result: err(
          mlErr(
            "timeout",
            `ML service response stream from ${url} timed out after ${timeoutMs}ms`,
            {
              cause
            }
          )
        ),
        retryable: true
      };
    }
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      result: err(mlErr("network", `Failed reading ML response from ${url}: ${detail}`, { cause })),
      retryable: true
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const snippet = rawText.slice(0, 240);
    return {
      result: err(
        mlErr(
          "http_error",
          `ML service ${url} returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
          { statusCode: response.status }
        )
      ),
      retryable: isRetryableStatus(response.status)
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (cause: unknown) {
    return {
      result: err(mlErr("invalid_response", `ML service ${url} returned non-JSON body`, { cause })),
      retryable: false
    };
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    const issues = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
      .join("; ");
    return {
      result: err(mlErr("invalid_response", `Invalid ML response from ${url}: ${issues}`)),
      retryable: false
    };
  }

  return { result: ok(validated.data), retryable: false };
}

async function postWithRetry<T>(
  url: string,
  payload: unknown,
  schema: z.ZodType<T>,
  opts: Required<
    Pick<
      MlClientOptions,
      "timeoutMs" | "maxRetries" | "retryBaseDelayMs" | "fetchImpl" | "sleepImpl"
    >
  >
): Promise<Result<T, MlClientError>> {
  let lastOutcome: AttemptOutcome<T> | undefined;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    if (attempt > 0) {
      const delayMs = opts.retryBaseDelayMs * 2 ** (attempt - 1);
      await opts.sleepImpl(delayMs);
    }

    const outcome = await postJsonOnce(url, payload, schema, opts.timeoutMs, opts.fetchImpl);
    if (outcome.result.ok || !outcome.retryable) {
      return outcome.result;
    }
    lastOutcome = outcome;
  }

  return (
    lastOutcome?.result ?? err(mlErr("network", `ML service request to ${url} exhausted retries`))
  );
}

function serializeEmbeddings(
  embeddings: readonly (readonly number[] | Float32Array)[]
): number[][] {
  return embeddings.map((vec) => Array.from(vec));
}

export function createMlClient(options: MlClientOptions): MlClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const runtimeOpts = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    retryBaseDelayMs: options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    sleepImpl: options.sleepImpl ?? defaultSleep
  };

  return {
    async embed(input: MlEmbedInput): Promise<Result<MlEmbedResult, MlClientError>> {
      if (input.texts.length === 0) {
        return err(mlErr("invalid_input", "embed() requires at least one text string"));
      }
      if (
        input.batchSize !== undefined &&
        (!Number.isInteger(input.batchSize) || input.batchSize < 1)
      ) {
        return err(mlErr("invalid_input", "batchSize must be a positive integer"));
      }

      const body = {
        texts: input.texts,
        ...(input.batchSize !== undefined ? { batch_size: input.batchSize } : {})
      };

      const res = await postWithRetry(
        `${baseUrl}/embed`,
        body,
        RawEmbedResponseSchema,
        runtimeOpts
      );
      if (!res.ok) {
        return res;
      }

      if (res.value.embeddings.length !== input.texts.length) {
        return err(
          mlErr(
            "invalid_response",
            `ML /embed returned ${res.value.embeddings.length} embeddings for ${input.texts.length} texts`
          )
        );
      }

      return ok({
        embeddings: res.value.embeddings.map((row) => new Float32Array(row)),
        model: res.value.model,
        dimension: res.value.dimension
      });
    },

    async cluster(input: MlClusterInput): Promise<Result<MlClusterResult, MlClientError>> {
      if (input.ids.length === 0 || input.embeddings.length === 0) {
        return err(mlErr("invalid_input", "cluster() requires non-empty ids and embeddings"));
      }
      if (input.ids.length !== input.embeddings.length) {
        return err(
          mlErr(
            "invalid_input",
            `cluster() length mismatch: ${input.ids.length} ids vs ${input.embeddings.length} embeddings`
          )
        );
      }

      const body = {
        ids: input.ids,
        embeddings: serializeEmbeddings(input.embeddings),
        ...(input.distanceThreshold !== undefined
          ? { distance_threshold: input.distanceThreshold }
          : {}),
        ...(input.minClusterSize !== undefined ? { min_cluster_size: input.minClusterSize } : {})
      };

      const res = await postWithRetry(
        `${baseUrl}/cluster`,
        body,
        RawClusterResponseSchema,
        runtimeOpts
      );
      if (!res.ok) {
        return res;
      }

      return ok({
        clusters: res.value.clusters.map((group) => ({
          clusterId: group.cluster_id,
          size: group.size,
          ids: group.ids,
          representativeIds: group.representative_ids
        })),
        noise: res.value.noise,
        distanceThreshold: res.value.distance_threshold,
        minClusterSize: res.value.min_cluster_size
      });
    }
  };
}

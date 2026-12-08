import { z } from "zod";
import { AutostepApiError, getApiBaseUrl } from "./client";
import { ApiErrorEnvelopeSchema } from "./schemas";

export const AgentSseEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text_delta"),
    text: z.string()
  }),
  z.object({
    type: z.literal("tool_call_started"),
    id: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown())
  }),
  z.object({
    type: z.literal("tool_call_result"),
    id: z.string(),
    name: z.string(),
    is_error: z.boolean(),
    summary: z.string()
  }),
  z.object({
    type: z.literal("done"),
    session_id: z.string(),
    iterations: z.number().int(),
    max_iterations_reached: z.boolean(),
    stop_reason: z.string(),
    tool_calls_count: z.number().int()
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string()
  })
]);

export type AgentSseEvent = z.infer<typeof AgentSseEventSchema>;

export interface StreamAgentChatParams {
  readonly message: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
  readonly onSessionId?: (sessionId: string) => void;
  readonly onEvent: (event: AgentSseEvent) => void;
}

function parseSseBlock(block: string): AgentSseEvent | null {
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }
  if (dataLines.length === 0) {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(dataLines.join("\n"));
  } catch {
    return null;
  }

  const validated = AgentSseEventSchema.safeParse(parsedJson);
  return validated.success ? validated.data : null;
}

export async function streamAgentChat(params: StreamAgentChatParams): Promise<void> {
  const url = `${getApiBaseUrl()}/api/v1/agent/chat`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream"
      },
      body: JSON.stringify({
        message: params.message,
        ...(params.sessionId !== undefined ? { session_id: params.sessionId } : {})
      }),
      ...(params.signal !== undefined ? { signal: params.signal } : {})
    });
  } catch (cause: unknown) {
    if (
      typeof cause === "object" &&
      cause !== null &&
      (cause as { readonly name?: unknown }).name === "AbortError"
    ) {
      throw cause;
    }
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new AutostepApiError({
      code: "NETWORK_ERROR",
      statusCode: 0,
      message: `Unable to reach Autostep API (${detail})`,
      isNetworkError: true
    });
  }

  const headerSessionId = response.headers.get("x-session-id");
  if (headerSessionId !== null && headerSessionId.trim().length > 0) {
    params.onSessionId?.(headerSessionId.trim());
  }

  if (!response.ok) {
    const rawText = await response.text();
    let parsedErr: unknown;
    try {
      parsedErr = JSON.parse(rawText);
    } catch {
      throw new AutostepApiError({
        code: `HTTP_${response.status}`,
        statusCode: response.status,
        message: rawText.slice(0, 200) || `Agent chat failed with status ${response.status}`
      });
    }
    const envelope = ApiErrorEnvelopeSchema.safeParse(parsedErr);
    if (envelope.success) {
      throw new AutostepApiError({
        code: envelope.data.error.code,
        statusCode: response.status,
        message: envelope.data.error.message
      });
    }
    throw new AutostepApiError({
      code: `HTTP_${response.status}`,
      statusCode: response.status,
      message: `Agent chat failed with HTTP ${response.status}`
    });
  }

  if (response.body === null) {
    throw new AutostepApiError({
      code: "STREAM_ERROR",
      statusCode: response.status,
      message: "API did not return a readable SSE stream"
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";

      for (const block of blocks) {
        const trimmed = block.trim();
        if (trimmed.length === 0) continue;
        const event = parseSseBlock(trimmed);
        if (event !== null) {
          if (event.type === "done") {
            params.onSessionId?.(event.session_id);
          }
          params.onEvent(event);
        }
      }
    }

    const trailing = buffer.trim();
    if (trailing.length > 0) {
      const event = parseSseBlock(trailing);
      if (event !== null) {
        if (event.type === "done") {
          params.onSessionId?.(event.session_id);
        }
        params.onEvent(event);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

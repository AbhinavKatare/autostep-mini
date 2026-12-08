"use client";

import { Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from "react";
import { AgentToolStepCard, type AgentToolStep } from "@/components/agent-tool-step-card";
import { MarkdownContent } from "@/components/markdown-content";
import { Button } from "@/components/ui/button";
import { streamAgentChat } from "@/lib/api/agent-stream";
import { AutostepApiError } from "@/lib/api/client";
import { useActivitiesQuery, useLoadSampleDataMutation } from "@/lib/query/hooks";
import { toast } from "@/lib/toast-bus";

const SUGGESTED_PROMPTS = [
  "What should we automate first?",
  "How much did the lead automation save?",
  "Give me our portfolio ROI breakdown",
  "List recent webhook events and their results"
] as const;

interface UserChatMessage {
  readonly id: string;
  readonly role: "user";
  readonly text: string;
}

interface AssistantChatMessage {
  readonly id: string;
  readonly role: "assistant";
  readonly text: string;
  readonly toolSteps: readonly AgentToolStep[];
  readonly isStreaming: boolean;
  readonly stopped?: boolean;
  readonly error?: string;
  readonly iterations?: number;
  readonly maxIterationsReached?: boolean;
}

type ChatMessage = UserChatMessage | AssistantChatMessage;

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function AgentPage(): JSX.Element {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [isStreaming, setIsStreaming] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);

  const activitiesQuery = useActivitiesQuery({ page: 1, limit: 1 });
  const loadSample = useLoadSampleDataMutation();
  const hasNoActivities = !activitiesQuery.isLoading && (activitiesQuery.data?.total ?? 0) === 0;

  const handleScroll = useCallback((): void => {
    const el = scrollContainerRef.current;
    if (el === null) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 96;
  }, []);

  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      bottomAnchorRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    }
  }, [messages]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const lastUserPrompt = [...messages].reverse().find((m) => m.role === "user")?.text;

  const sendPrompt = useCallback(
    async (rawPrompt: string): Promise<void> => {
      const prompt = rawPrompt.trim();
      if (prompt.length === 0 || isStreaming) {
        return;
      }

      const userMsgId = makeId("usr");
      const assistantMsgId = makeId("ast");

      const controller = new AbortController();
      abortControllerRef.current = controller;
      shouldAutoScrollRef.current = true;
      setInputValue("");
      setIsStreaming(true);

      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: "user", text: prompt },
        {
          id: assistantMsgId,
          role: "assistant",
          text: "",
          toolSteps: [],
          isStreaming: true
        }
      ]);

      const updateAssistant = (
        updater: (current: AssistantChatMessage) => AssistantChatMessage
      ): void => {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId && m.role === "assistant" ? updater(m) : m))
        );
      };

      try {
        await streamAgentChat({
          message: prompt,
          ...(sessionId !== undefined ? { sessionId } : {}),
          signal: controller.signal,
          onSessionId(sid) {
            setSessionId(sid);
          },
          onEvent(ev) {
            switch (ev.type) {
              case "text_delta":
                updateAssistant((cur) => ({ ...cur, text: cur.text + ev.text }));
                break;
              case "tool_call_started":
                updateAssistant((cur) => ({
                  ...cur,
                  toolSteps: [
                    ...cur.toolSteps,
                    {
                      id: ev.id,
                      name: ev.name,
                      args: ev.args,
                      status: "running"
                    }
                  ]
                }));
                break;
              case "tool_call_result":
                updateAssistant((cur) => ({
                  ...cur,
                  toolSteps: cur.toolSteps.map((step) =>
                    step.id === ev.id
                      ? {
                          ...step,
                          status: ev.is_error ? "error" : "completed",
                          summary: ev.summary
                        }
                      : step
                  )
                }));
                break;
              case "done":
                setSessionId(ev.session_id);
                updateAssistant((cur) => ({
                  ...cur,
                  isStreaming: false,
                  iterations: ev.iterations,
                  maxIterationsReached: ev.max_iterations_reached
                }));
                break;
              case "error":
                updateAssistant((cur) => ({
                  ...cur,
                  isStreaming: false,
                  error: ev.message
                }));
                break;
            }
          }
        });
      } catch (cause: unknown) {
        if (controller.signal.aborted) {
          updateAssistant((cur) => ({
            ...cur,
            isStreaming: false,
            stopped: true,
            toolSteps: cur.toolSteps.map((s) =>
              s.status === "running" ? { ...s, status: "error", summary: "Cancelled" } : s
            )
          }));
        } else {
          const message =
            cause instanceof AutostepApiError
              ? cause.message
              : cause instanceof Error
                ? cause.message
                : "Failed to reach the agent endpoint.";
          updateAssistant((cur) => ({
            ...cur,
            isStreaming: false,
            error: message
          }));
          toast.error("Agent request failed", message);
        }
      } finally {
        setIsStreaming(false);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [isStreaming, sessionId]
  );

  const handleStop = (): void => {
    abortControllerRef.current?.abort();
  };

  const handleRetry = (): void => {
    if (lastUserPrompt === undefined || isStreaming) {
      return;
    }
    void sendPrompt(lastUserPrompt);
  };

  const handleClearChat = (): void => {
    if (isStreaming) {
      abortControllerRef.current?.abort();
    }
    setMessages([]);
    setSessionId(undefined);
  };

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void sendPrompt(inputValue);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendPrompt(inputValue);
    }
  };

  return (
    <div className="flex h-[calc(100vh-7rem)] flex-col">
      {/* Header strip */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-base font-semibold text-foreground">Automation analyst</h2>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            Answers cite live SQLite tool results
          </span>
        </div>

        <div className="flex items-center gap-2">
          {sessionId !== undefined && (
            <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
              {sessionId.slice(0, 12)}
            </span>
          )}
          {messages.length > 0 && (
            <Button size="sm" variant="ghost" onClick={handleClearChat}>
              Clear session
            </Button>
          )}
        </div>
      </div>

      {/* Empty-dataset notice */}
      {hasNoActivities && (
        <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded border border-warning/35 bg-warning/10 px-4 py-2 text-xs">
          <span className="text-warning">
            No work activities loaded yet. Load sample data so tool queries return workspace
            metrics.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={loadSample.isPending}
            onClick={() => loadSample.mutate()}
          >
            {loadSample.isPending ? "Loading..." : "Load sample data"}
          </Button>
        </div>
      )}

      {/* Conversation stream */}
      <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto py-6">
        {messages.length === 0 ? (
          <div className="max-w-2xl pt-8">
            <h3 className="text-base font-semibold text-foreground">
              Query ranked opportunities, ROI reports, or webhook logs
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Select a prompt or enter a question below. Tool arguments and summaries appear inline
              above each answer.
            </p>

            <div className="mt-5 flex flex-wrap gap-2">
              {SUGGESTED_PROMPTS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => void sendPrompt(chip)}
                  className="rounded border border-border bg-card px-3 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="max-w-3xl space-y-6">
            {messages.map((msg) => {
              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="border-l-2 border-primary pl-3.5">
                    <p className="text-xs font-medium text-muted-foreground">Question</p>
                    <p className="mt-0.5 text-sm text-foreground">{msg.text}</p>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="space-y-3">
                  {msg.toolSteps.length > 0 && (
                    <div className="space-y-1.5">
                      {msg.toolSteps.map((step) => (
                        <AgentToolStepCard key={step.id} step={step} />
                      ))}
                    </div>
                  )}

                  {msg.text.length > 0 && (
                    <div className="text-sm text-foreground">
                      <MarkdownContent content={msg.text} />
                      {msg.isStreaming && (
                        <span className="ml-1 inline-block h-3.5 w-1.5 bg-primary align-middle" />
                      )}
                    </div>
                  )}

                  {msg.isStreaming && msg.text.length === 0 && msg.toolSteps.length === 0 && (
                    <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      <span>Running query...</span>
                    </div>
                  )}

                  {msg.stopped && (
                    <p className="text-xs text-muted-foreground">Generation stopped.</p>
                  )}

                  {msg.error !== undefined && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
                      <span>{msg.error}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handleRetry}
                        disabled={isStreaming}
                      >
                        Retry
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={bottomAnchorRef} />
          </div>
        )}
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="shrink-0 border-t border-border pt-3">
        <div className="flex max-w-3xl items-end gap-2">
          <textarea
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            placeholder="Ask about ranked candidates, hours saved, or webhook runs..."
            aria-label="Message automation analyst"
            className="max-h-32 min-h-[36px] flex-1 resize-none rounded border border-input bg-card px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />

          {isStreaming ? (
            <Button type="button" variant="destructive" onClick={handleStop}>
              Stop
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              {lastUserPrompt !== undefined && (
                <Button type="button" variant="outline" onClick={handleRetry}>
                  Retry
                </Button>
              )}
              <Button type="submit" disabled={inputValue.trim().length === 0}>
                Ask
              </Button>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}

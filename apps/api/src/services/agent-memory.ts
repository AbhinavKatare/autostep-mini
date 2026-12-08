import type { LlmChatMessage } from "../llm/client.js";

export type AgentConversationMessage = Exclude<LlmChatMessage, { readonly role: "system" }>;

export interface AgentSessionStoreOptions {
  readonly maxMessagesPerSession?: number;
  readonly maxSessions?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

interface StoredSession {
  readonly messages: AgentConversationMessage[];
  updatedAt: number;
}

function isPlainUserTextMessage(message: AgentConversationMessage): boolean {
  return message.role === "user";
}

function cloneMessage(message: AgentConversationMessage): AgentConversationMessage {
  if (message.role === "assistant" && message.tool_calls !== undefined) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.tool_calls.map((tc) => ({
        id: tc.id,
        type: tc.type,
        function: { ...tc.function }
      }))
    };
  }
  return { ...message };
}

function trimToTurnBoundary(
  messages: readonly AgentConversationMessage[],
  maxMessages: number
): AgentConversationMessage[] {
  if (messages.length <= maxMessages) {
    return messages.map(cloneMessage);
  }

  const candidateStart = messages.length - maxMessages;
  for (let idx = candidateStart; idx < messages.length; idx += 1) {
    const msg = messages[idx];
    if (msg !== undefined && isPlainUserTextMessage(msg)) {
      return messages.slice(idx).map(cloneMessage);
    }
  }

  // Fallback: scan backward for the most recent user turn boundary
  for (let idx = candidateStart - 1; idx >= 0; idx -= 1) {
    const msg = messages[idx];
    if (msg !== undefined && isPlainUserTextMessage(msg)) {
      return messages.slice(idx).map(cloneMessage);
    }
  }

  return messages.map(cloneMessage);
}

export class AgentSessionStore {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly maxMessagesPerSession: number;
  private readonly maxSessions: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: AgentSessionStoreOptions = {}) {
    this.maxMessagesPerSession = Math.max(2, options.maxMessagesPerSession ?? 24);
    this.maxSessions = Math.max(1, options.maxSessions ?? 200);
    this.ttlMs = Math.max(1_000, options.ttlMs ?? 60 * 60 * 1000);
    this.now = options.now ?? (() => Date.now());
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, entry] of this.sessions.entries()) {
      if (entry.updatedAt < cutoff) {
        this.sessions.delete(id);
      }
    }
  }

  private evictOldestIfNeeded(): void {
    while (this.sessions.size > this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.sessions.delete(oldestKey);
    }
  }

  getMessages(sessionId: string): AgentConversationMessage[] {
    this.pruneExpired();
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) {
      return [];
    }
    // Touch LRU order
    existing.updatedAt = this.now();
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, existing);
    return existing.messages.map(cloneMessage);
  }

  saveMessages(sessionId: string, messages: readonly AgentConversationMessage[]): void {
    this.pruneExpired();
    const trimmed = trimToTurnBoundary(messages, this.maxMessagesPerSession);
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, {
      messages: trimmed,
      updatedAt: this.now()
    });
    this.evictOldestIfNeeded();
  }

  clearSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  size(): number {
    this.pruneExpired();
    return this.sessions.size;
  }
}

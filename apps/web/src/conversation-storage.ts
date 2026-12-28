export type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

const STORAGE_KEY = "independent-ai.conversation.v1";
const MAX_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 50_000;
const MAX_TOTAL_CHARS = 200_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseConversation(value: string | null): ConversationMessage[] {
  if (!value || value.length > MAX_TOTAL_CHARS * 2) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];

    const messages: ConversationMessage[] = [];
    let totalChars = 0;

    for (const item of parsed.slice(-MAX_MESSAGES)) {
      if (
        !isRecord(item) ||
        typeof item.id !== "string" ||
        item.id.length < 1 ||
        item.id.length > 100 ||
        (item.role !== "user" && item.role !== "assistant") ||
        typeof item.content !== "string" ||
        item.content.length > MAX_MESSAGE_CHARS
      ) {
        continue;
      }

      if (totalChars + item.content.length > MAX_TOTAL_CHARS) continue;

      messages.push({
        id: item.id,
        role: item.role,
        content: item.content,
      });
      totalChars += item.content.length;
    }

    return messages;
  } catch {
    return [];
  }
}

export function serializeConversation(messages: ConversationMessage[]): string {
  const bounded: ConversationMessage[] = [];
  let totalChars = 0;

  for (const message of messages.slice(-MAX_MESSAGES).reverse()) {
    if (message.content.length > MAX_MESSAGE_CHARS) continue;
    if (totalChars + message.content.length > MAX_TOTAL_CHARS) continue;

    bounded.push(message);
    totalChars += message.content.length;
  }

  return JSON.stringify(bounded.reverse());
}

export function loadConversation(): ConversationMessage[] {
  try {
    return parseConversation(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveConversation(messages: ConversationMessage[]): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeConversation(messages));
    return true;
  } catch {
    return false;
  }
}

export function clearConversation(): boolean {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

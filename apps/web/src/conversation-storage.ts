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


export type AgentRunRecord = {
  id: string;
  task: string;
  owner: string;
  repository: string;
  ref: string;
  status: "planning" | "planned" | "failed";
  summary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

const AGENT_RUNS_KEY = "independent-ai.agent-runs.v1";
const MAX_AGENT_RUNS = 30;
const MAX_AGENT_TASK_CHARS = 4000;
const MAX_AGENT_SUMMARY_CHARS = 1000;

export function parseAgentRuns(value: string | null): AgentRunRecord[] {
  if (!value || value.length > 250_000) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];

    return parsed.slice(-MAX_AGENT_RUNS).flatMap((item): AgentRunRecord[] => {
      if (
        !isRecord(item) ||
        typeof item.id !== "string" ||
        item.id.length < 1 ||
        item.id.length > 100 ||
        typeof item.task !== "string" ||
        item.task.length < 1 ||
        item.task.length > MAX_AGENT_TASK_CHARS ||
        typeof item.owner !== "string" ||
        item.owner.length > 100 ||
        typeof item.repository !== "string" ||
        item.repository.length > 100 ||
        typeof item.ref !== "string" ||
        item.ref.length > 250 ||
        !["planning", "planned", "failed"].includes(String(item.status)) ||
        typeof item.createdAt !== "string" ||
        typeof item.updatedAt !== "string"
      ) {
        return [];
      }

      const record: AgentRunRecord = {
        id: item.id,
        task: item.task,
        owner: item.owner,
        repository: item.repository,
        ref: item.ref,
        status: item.status as AgentRunRecord["status"],
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };

      if (typeof item.summary === "string") {
        record.summary = item.summary.slice(0, MAX_AGENT_SUMMARY_CHARS);
      }
      if (typeof item.error === "string") {
        record.error = item.error.slice(0, 500);
      }
      if (record.status === "planning") {
        record.status = "failed";
        record.error = "페이지가 닫히거나 새로고침되어 작업 결과를 확인하지 못했어.";
      }

      return [record];
    });
  } catch {
    return [];
  }
}

export function loadAgentRuns(): AgentRunRecord[] {
  try {
    return parseAgentRuns(window.localStorage.getItem(AGENT_RUNS_KEY));
  } catch {
    return [];
  }
}

export function saveAgentRuns(runs: AgentRunRecord[]): boolean {
  try {
    window.localStorage.setItem(
      AGENT_RUNS_KEY,
      JSON.stringify(runs.slice(-MAX_AGENT_RUNS)),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearAgentRuns(): boolean {
  try {
    window.localStorage.removeItem(AGENT_RUNS_KEY);
    return true;
  } catch {
    return false;
  }
}

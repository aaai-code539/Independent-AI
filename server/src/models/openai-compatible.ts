export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ModelConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
};

function createRequestSignal(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

export async function requestChatCompletion(
  config: ModelConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
): Promise<Response> {
  let response: Response;

  try {
    response = await fetch(
      `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: true,
          temperature: 0.7,
        }),
        signal: createRequestSignal(signal, config.timeoutMs),
      },
    );
  } catch (error) {
    throw new Error("Model provider request failed", { cause: error });
  }

  return response;
}

export async function requestChatCompletionOnce(
  config: ModelConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(
      `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: false,
          temperature: 0.2,
        }),
        signal: createRequestSignal(signal, config.timeoutMs),
      },
    );
  } catch (error) {
    throw new Error("Model provider request failed", { cause: error });
  }
}

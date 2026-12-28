export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ModelConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
};

export async function requestChatCompletion(
  config: ModelConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
  const combinedSignal = AbortSignal.any([signal, timeoutSignal]);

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
        signal: combinedSignal,
      },
    );
  } catch (error) {
    throw new Error("Model provider request failed", { cause: error });
  }

  return response;
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { clearConversation, loadConversation, saveConversation } from "./conversation-storage.js";
import RepositoryWorkspace from "./RepositoryWorkspace.js";

type Message = { id: string; role: "user" | "assistant"; content: string };
type ProviderChunk = { choices?: Array<{ delta?: { content?: string } }> };
type AvailableModel = { id: string; provider: string; active: boolean };

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

function createId(): string {
  return String(Date.now()) + "-" + Math.random().toString(36).slice(2);
}

export default function App() {
  const [messages, setMessages] = useState<Message[]>(loadConversation);
  const [storageWarning, setStorageWarning] = useState(false);
  const [input, setInput] = useState("");
  const [chatMode, setChatMode] = useState<"general" | "ui_design">("general");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState("");
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const conversationRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      const saved = saveConversation(messages.filter((message) => message.content.length > 0));
      setStorageWarning(!saved);
    }, 300);
    return () => window.clearTimeout(timeoutId);
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function loadAvailableModels(): Promise<void> {
    if (modelsLoading) return;
    setModelsLoading(true);
    setModelsError("");
    try {
      const response = await fetch(API_BASE + "/api/models");
      if (!response.ok) throw new Error("모델 목록 조회 실패 (" + response.status + ")");
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || !("models" in body) || !Array.isArray(body.models)) {
        throw new Error("모델 목록 응답 형식이 올바르지 않아.");
      }
      const available = body.models.filter((item): item is AvailableModel =>
        typeof item === "object" && item !== null &&
        "id" in item && typeof item.id === "string" &&
        "provider" in item && typeof item.provider === "string" &&
        "active" in item && typeof item.active === "boolean"
      );
      setModels(available);
    } catch (cause) {
      setModelsError(cause instanceof Error ? cause.message : "모델 목록을 불러오지 못했어.");
    } finally {
      setModelsLoading(false);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || isSending) return;

    const userMessage: Message = { id: createId(), role: "user", content };
    const assistantMessage: Message = { id: createId(), role: "assistant", content: "" };
    const nextMessages = [...messages, userMessage];
    setMessages([...nextMessages, assistantMessage]);
    setInput("");
    setError("");
    setPlusMenuOpen(false);
    setIsSending(true);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch(API_BASE + "/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: chatMode,
          messages: nextMessages.map(({ role, content: text }) => ({ role, content: text })),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let message = "요청 실패 (" + response.status + ")";
        try {
          const body = (await response.json()) as { message?: string };
          if (body.message) message = body.message;
        } catch {
          // Keep the HTTP status message when the response is not JSON.
        }
        throw new Error(message);
      }
      if (!response.body) throw new Error("스트리밍 응답을 읽을 수 없어.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";

      const consumeLine = (line: string): void => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: ProviderChunk;
        try {
          chunk = JSON.parse(data) as ProviderChunk;
        } catch (cause) {
          throw new Error("모델 응답 형식이 올바르지 않아.", { cause });
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          answer += delta;
          setMessages((current) => current.map((item) =>
            item.id === assistantMessage.id ? { ...item, content: answer } : item
          ));
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) consumeLine(line.replace(/\r$/, ""));
        if (done) {
          if (buffer) consumeLine(buffer.replace(/\r$/, ""));
          break;
        }
      }

      if (!answer) {
        setMessages((current) => current.map((item) =>
          item.id === assistantMessage.id
            ? { ...item, content: "응답이 비어 있어. 서버의 모델 설정과 제공자 응답을 확인해 줘." }
            : item
        ));
      }
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") {
        setMessages((current) => current.map((item) =>
          item.id === assistantMessage.id ? { ...item, content: item.content || "응답이 중지됐어." } : item
        ));
        return;
      }
      const message = cause instanceof Error ? cause.message : "알 수 없는 오류가 발생했어.";
      setError(message);
      setMessages((current) => current.filter((item) => item.id !== assistantMessage.id));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsSending(false);
    }
  }

  function stopGeneration(): void {
    abortRef.current?.abort();
  }

  function startNewChat(): void {
    if (messages.length > 0 && !window.confirm("이 기기에 저장된 현재 대화를 삭제할까?")) return;
    clearConversation();
    setMessages([]);
    setError("");
    setStorageWarning(false);
    setInput("");
  }

  function scrollToRepository(): void {
    setPlusMenuOpen(false);
    document.querySelector(".repo-workspace")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const activeModel = models.find((model) => model.active);
  const firstUserMessage = messages.find((message) => message.role === "user")?.content ?? "";
  const conversationTitle = messages.length > 0
    ? (firstUserMessage.slice(0, 42) || "대화")
    : "새 대화";

  return (
    <main className="app-shell">
      <aside className="desktop-sidebar">
        <div className="sidebar-main">
          <a className="brand" href="/" aria-label="Independent AI 홈">
            <span className="brand-mark" aria-hidden="true">&lt;/&gt;</span>
            <span>Independent AI</span>
          </a>
          <button className="new-chat-button" type="button" onClick={startNewChat}>
            <span aria-hidden="true">＋</span><span>새 대화</span><kbd>Ctrl K</kbd>
          </button>
          <nav className="sidebar-nav" aria-label="워크스페이스">
            <button type="button" className="sidebar-nav-item active" onClick={() => conversationRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>
              <span aria-hidden="true">◷</span> 현재 대화
            </button>
            <button type="button" className="sidebar-nav-item" onClick={scrollToRepository}>
              <span aria-hidden="true">▣</span> GitHub 저장소
            </button>
            <button type="button" className="sidebar-nav-item" onClick={scrollToRepository}>
              <span aria-hidden="true">⌘</span> 코딩 작업 공간
            </button>
          </nav>
        </div>
        <div className="sidebar-footer">
          <div className="sidebar-repo"><span className="repo-dot" /><span>Independent-AI</span><span className="repo-branch">main</span></div>
          <button className="sidebar-clear-button" type="button" onClick={startNewChat}>현재 대화 지우기</button>
        </div>
      </aside>

      <div className="main-pane">
        <header className="workspace-header">
          <div className="workspace-heading">
            <div className="mobile-brand"><span className="brand-mark" aria-hidden="true">&lt;/&gt;</span><span>Independent AI</span></div>
            <div className="workspace-title-row">
              <h1>{conversationTitle}</h1>
              <span className="mode-badge">{chatMode === "general" ? "일반 대화" : "UI 디자인 모드"}</span>
            </div>
          </div>
          <div className="active-model">
            <span>사용 중인 모델</span>
            <strong>{activeModel?.id ?? "서버 기본 모델"}</strong>
          </div>
        </header>

        <section className="conversation" aria-live="polite" ref={conversationRef}>
          <div className="conversation-inner">
            <RepositoryWorkspace apiBase={API_BASE} />
            {messages.length === 0 ? (
              <div className="welcome">
                <div className="welcome-mark" aria-hidden="true">&lt;/&gt;</div>
                <p className="eyebrow">INDEPENDENT INTELLIGENCE</p>
                <h2>무엇을 함께 만들어 볼까?</h2>
                <p className="welcome-copy">질문하고, 코드를 분석하고, 복잡한 작업을 단계별로 진행해 봐.</p>
                <div className="suggestions">
                  <button type="button" onClick={() => setInput("새 프로젝트의 아키텍처를 설계해 줘.")}><span>⌘</span> 프로젝트 설계</button>
                  <button type="button" onClick={() => setInput("이 코드의 버그를 찾아서 원인과 수정안을 설명해 줘.")}><span>⌕</span> 코드 디버깅</button>
                  <button type="button" onClick={() => setInput("복잡한 작업을 실행 가능한 단계로 나눠 줘.")}><span>◇</span> 작업 계획</button>
                  <button type="button" onClick={() => {
                    setChatMode("ui_design");
                    setInput("모바일과 데스크톱에서 모두 완성도 높은 UI를 설계하고 구현해 줘. 요구사항을 먼저 정리하고, 시각적 계층·간격·타이포그래피·색상·반응형·접근성을 고려해 실제 적용 가능한 코드로 제안해 줘.");
                  }}><span>✳</span> UI 디자인 전문</button>
                </div>
              </div>
            ) : (
              <div className="message-list">
                {messages.map((message) => (
                  <article className={"message " + message.role} key={message.id}>
                    <div className="message-avatar" aria-hidden="true">{message.role === "user" ? "Y" : "</>"}</div>
                    <div className="message-body">
                      <div className="message-role">{message.role === "user" ? "나" : "Independent AI"}</div>
                      <div className="message-content">
                        {message.content || (isSending ? <span className="typing">생각하는 중<span>.</span><span>.</span><span>.</span></span> : "")}
                      </div>
                    </div>
                  </article>
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </section>

        <footer className="composer-wrap">
          <div className="composer-inner">
            <div className="mode-switch" role="group" aria-label="AI 작업 모드">
              <button type="button" className={chatMode === "general" ? "active" : ""} aria-pressed={chatMode === "general"} onClick={() => setChatMode("general")}>일반 대화</button>
              <button type="button" className={chatMode === "ui_design" ? "active" : ""} aria-pressed={chatMode === "ui_design"} onClick={() => setChatMode("ui_design")}>✳ UI 전문 AI</button>
            </div>
            {error && <p className="error-message" role="alert">{error}</p>}
            {storageWarning && <p className="error-message">대화를 이 기기에 저장하지 못했어. 브라우저 저장 공간을 확인해 줘.</p>}
            <div className="composer-shell">
              {plusMenuOpen && (
                <div className="plus-menu" role="menu" aria-label="추가 기능">
                  <button type="button" className="plus-menu-item" role="menuitem" onClick={() => void loadAvailableModels()}>
                    <span className="plus-menu-icon">◈</span><span>모델 선택</span><span className="plus-menu-arrow">›</span>
                  </button>
                  <div className="model-list" aria-live="polite">
                    {modelsLoading && <p className="model-hint">사용 가능한 모델 확인 중…</p>}
                    {modelsError && <p className="model-error">{modelsError}</p>}
                    {!modelsLoading && !modelsError && models.length === 0 && <p className="model-hint">등록된 모델이 없어. 서버 모델 설정을 확인해 줘.</p>}
                    {models.map((model) => (
                      <div className={"model-row " + (model.active ? "active" : "")} key={model.id}>
                        <span className="model-name">{model.id}</span>
                        <span className="model-provider">{model.provider}</span>
                        {model.active && <span className="model-active">사용 중</span>}
                      </div>
                    ))}
                    <p className="model-hint">목록은 서버에서 제공된 설정이야. 현재 모델 전환은 지원하지 않아.</p>
                  </div>
                  <button type="button" className="plus-menu-item" role="menuitem" onClick={scrollToRepository}>
                    <span className="plus-menu-icon">⌘</span><span>GitHub 저장소 연결</span><span className="plus-menu-arrow">↗</span>
                  </button>
                  <button type="button" className="plus-menu-item" role="menuitem" onClick={() => setChatMode((current) => current === "general" ? "ui_design" : "general")}>
                    <span className="plus-menu-icon">✳</span><span>UI 디자인 모드</span><span className="plus-menu-arrow">{chatMode === "ui_design" ? "켜짐" : "끔"}</span>
                  </button>
                </div>
              )}
              <form className="composer" onSubmit={sendMessage}>
                <button
                  className={"plus-trigger " + (plusMenuOpen ? "open" : "")}
                  type="button"
                  aria-label="추가 기능 열기"
                  aria-expanded={plusMenuOpen}
                  onClick={() => {
                    const nextOpen = !plusMenuOpen;
                    setPlusMenuOpen(nextOpen);
                    if (nextOpen && models.length === 0) void loadAvailableModels();
                  }}
                >{plusMenuOpen ? "×" : "+"}</button>
                <textarea
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder="Independent AI에게 메시지 보내기"
                  rows={1}
                  maxLength={12000}
                  aria-label="메시지 입력"
                />
                {isSending ? (
                  <button className="send-button stop-button" type="button" onClick={stopGeneration} aria-label="응답 중지">■</button>
                ) : (
                  <button className="send-button" type="submit" disabled={!input.trim()} aria-label="메시지 전송">↑</button>
                )}
              </form>
            </div>
            <p className="disclaimer">대화는 이 기기의 브라우저에 저장돼. Independent AI는 실수를 할 수 있어. 중요한 결과는 검증해 줘.</p>
          </div>
        </footer>
      </div>
    </main>
  );
}
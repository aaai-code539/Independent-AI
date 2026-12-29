import { useEffect, useRef, useState, type FormEvent } from "react";
import { clearConversation, loadConversation, saveConversation } from "./conversation-storage.js";
import RepositoryWorkspace from "./RepositoryWorkspace.js";

type Message = { id: string; role: "user" | "assistant"; content: string };
type ProviderChunk = { choices?: Array<{ delta?: { content?: string } }> };
type AvailableModel = { id: string; provider: string; active: boolean };

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
function createId(): string { return String(Date.now()) + "-" + Math.random().toString(36).slice(2); }

export default function App() {
  const [messages, setMessages] = useState<Message[]>(loadConversation);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState("");
  const [storageWarning, setStorageWarning] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const conversationRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages]);
  useEffect(() => {
    const timeoutId = window.setTimeout(() => setStorageWarning(!saveConversation(messages.filter((m) => m.content.length > 0))), 300);
    return () => window.clearTimeout(timeoutId);
  }, [messages]);
  useEffect(() => () => abortRef.current?.abort(), []);

  async function loadModels(): Promise<void> {
    if (modelsLoading) return;
    setModelsLoading(true); setModelsError("");
    try {
      const response = await fetch(API_BASE + "/api/models");
      if (!response.ok) throw new Error("모델 목록 조회 실패 (" + response.status + ")");
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || !("models" in body) || !Array.isArray(body.models)) throw new Error("모델 목록 응답 형식이 올바르지 않아.");
      setModels(body.models.filter((item): item is AvailableModel => typeof item === "object" && item !== null && "id" in item && typeof item.id === "string" && "provider" in item && typeof item.provider === "string" && "active" in item && typeof item.active === "boolean"));
    } catch (cause) {
      setModelsError(cause instanceof Error ? cause.message : "모델 목록을 불러오지 못했어.");
    } finally { setModelsLoading(false); }
  }

  async function sendMessage(event?: FormEvent<HTMLFormElement>, override?: string): Promise<void> {
    event?.preventDefault();
    const content = (override ?? input).trim();
    if (!content || isSending) return;
    const userMessage: Message = { id: createId(), role: "user", content };
    const assistantMessage: Message = { id: createId(), role: "assistant", content: "" };
    const nextMessages = [...messages, userMessage];
    setMessages([...nextMessages, assistantMessage]);
    setInput(""); setError(""); setPlusOpen(false); setModelOpen(false); setIsSending(true);
    if (composerRef.current) composerRef.current.style.height = "auto";
    const controller = new AbortController(); abortRef.current = controller;
    try {
      const response = await fetch(API_BASE + "/api/chat", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: nextMessages.map(({ role, content: text }) => ({ role, content: text })) }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = "요청 실패 (" + response.status + ")";
        try { const body = await response.json() as { message?: string }; if (body.message) message = body.message; }
        catch (cause) { if (!(cause instanceof SyntaxError)) throw cause; }
        throw new Error(message);
      }
      if (!response.body) throw new Error("스트리밍 응답을 읽을 수 없어.");
      const reader = response.body.getReader(); const decoder = new TextDecoder();
      let buffer = ""; let answer = "";
      const consumeLine = (line: string): void => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: ProviderChunk;
        try { chunk = JSON.parse(data) as ProviderChunk; }
        catch (cause) { throw new Error("모델 응답 형식이 올바르지 않아.", { cause }); }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          answer += delta;
          setMessages((current) => current.map((item) => item.id === assistantMessage.id ? { ...item, content: answer } : item));
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
        for (const line of lines) consumeLine(line.replace(/\r$/, ""));
        if (done) { if (buffer) consumeLine(buffer.replace(/\r$/, "")); break; }
      }
      if (!answer) setMessages((current) => current.map((item) => item.id === assistantMessage.id ? { ...item, content: "응답이 비어 있어. 서버의 모델 설정과 제공자 응답을 확인해 줘." } : item));
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") {
        setMessages((current) => current.map((item) => item.id === assistantMessage.id ? { ...item, content: item.content || "응답이 중지됐어." } : item));
      } else {
        setError(cause instanceof Error ? cause.message : "알 수 없는 오류가 발생했어.");
        setMessages((current) => current.filter((item) => item.id !== assistantMessage.id));
      }
    } finally { if (abortRef.current === controller) abortRef.current = null; setIsSending(false); }
  }

  function startNewChat(): void {
    if (messages.length > 0 && !window.confirm("이 기기에 저장된 현재 대화를 삭제할까?")) return;
    abortRef.current?.abort(); clearConversation(); setMessages([]); setError(""); setStorageWarning(false); setInput("");
    setSidebarOpen(false);
  }
  function scrollToAgent(): void {
    setPlusOpen(false); setSidebarOpen(false);
    document.querySelector(".repo-workspace")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const activeModel = models.find((model) => model.active);
  const firstUserMessage = messages.find((message) => message.role === "user")?.content ?? "";
  const title = messages.length ? (firstUserMessage.slice(0, 34) || "대화") : "새 대화";
  const filteredModels = models.filter((model) => (model.id + " " + model.provider).toLowerCase().includes(modelQuery.toLowerCase()));

  return (
    <main className="stitch-app">
      <header className="stitch-header">
        <div className="stitch-header-left">
          <button className="icon-button" type="button" aria-label="사이드바 열기" onClick={() => setSidebarOpen(true)}>☰</button>
          <div className="stitch-heading"><strong>{title}</strong><span>Independent-AI · main</span></div>
        </div>
        <div className="stitch-header-actions">
          <button className="icon-button" type="button" aria-label="새 대화 시작" onClick={startNewChat}>▱</button>
          <button className="icon-button" type="button" aria-label="대화 추가 메뉴" onClick={() => setPlusOpen((v) => !v)}>⋮</button>
        </div>
      </header>

      <section className="stitch-conversation" ref={conversationRef} aria-live="polite">
        <div className="stitch-content">
          {messages.length === 0 ? (
            <section className="stitch-welcome">
              <div className="stitch-welcome-brand"><span className="stitch-logo">⌘</span><span>Independent AI</span></div>
              <h1>무엇을 함께 만들까요?</h1>
              <p>특정 AI 제공자에 종속되지 않고, 원하는 모델로 대화하고 코드 에이전트에게 실제 저장소 작업을 맡길 수 있습니다.</p>
              <div className="stitch-starters">
                <button type="button" onClick={() => void sendMessage(undefined, "Fastify SSE 스트리밍 중 클라이언트 연결 종료 시 메모리 누수를 막는 패턴을 코드로 보여줘.")}><span>terminal</span><b>Fastify SSE 연결 종료 처리</b><small>스트리밍 중단 및 AbortController 정리 패턴</small></button>
                <button type="button" onClick={() => { scrollToAgent(); }}><span>smart_toy</span><b>Agent로 저장소 작업</b><small>다중 파일 수정 및 Diff 검토 시작하기</small></button>
                <button type="button" onClick={() => void sendMessage(undefined, "React 19에서 useOptimistic으로 채팅 메시지 전송 지연을 없애는 구조를 설명해줘.")}><span>code</span><b>React 19 낙관적 업데이트</b><small>전송 직후 UI 반영과 실패 롤백 처리</small></button>
              </div>
            </section>
          ) : (
            <div className="stitch-messages">
              {messages.map((message) => (
                <article className={"stitch-message " + message.role} key={message.id}>
                  {message.role === "user" ? (
                    <div className="stitch-user-bubble">{message.content}</div>
                  ) : (
                    <>
                      <div className="stitch-assistant-label"><span className="stitch-mini-logo">⌘</span><b>{activeModel?.id ?? "Independent AI"}</b><small>{isSending && !message.content ? "· 생성 중..." : "· 응답"}</small></div>
                      <div className="stitch-answer">{message.content || (isSending ? <span className="typing">생각하는 중...</span> : "")}</div>
                    </>
                  )}
                </article>
              ))}
              <div ref={bottomRef} />
            </div>
          )}
          <div className="stitch-agent-anchor"><RepositoryWorkspace apiBase={API_BASE} /></div>
        </div>
      </section>

      {(plusOpen || modelOpen) && <button className="stitch-dismiss" type="button" aria-label="메뉴 닫기" onClick={() => { setPlusOpen(false); setModelOpen(false); }} />}
      {plusOpen && (
        <div className="stitch-popover stitch-plus-popover" role="menu" aria-label="추가 기능 메뉴">
          <button type="button" onClick={() => { setPlusOpen(false); scrollToAgent(); }}><span>smart_toy</span><b>에이전트 작업</b><small>브랜치 생성 및 다중 파일 수정 시작</small></button>
          <button type="button" onClick={() => { setPlusOpen(false); scrollToAgent(); }}><span>folder</span><b>프로젝트 연결</b><small>GitHub 저장소 컨텍스트 추가</small></button>
          <button type="button" onClick={() => { setPlusOpen(false); void loadModels(); setModelOpen(true); }}><span>neurology</span><b>모델 목록 보기</b><small>서버에 등록된 모델 확인</small></button>
        </div>
      )}
      {modelOpen && (
        <div className="stitch-popover stitch-model-popover" role="dialog" aria-label="AI 모델 목록">
          <input value={modelQuery} onChange={(event) => setModelQuery(event.target.value)} placeholder="모델 이름 또는 제공자 검색..." />
          {modelsLoading && <p>모델 목록 불러오는 중…</p>}
          {modelsError && <p className="stitch-error">{modelsError}</p>}
          {!modelsLoading && !modelsError && filteredModels.map((model) => <div className={"stitch-model-row " + (model.active ? "active" : "")} key={model.id}><div><b>{model.id}</b><small>{model.provider}</small></div>{model.active && <span>사용 중</span>}</div>)}
          {!modelsLoading && !modelsError && models.length === 0 && <p>등록된 모델이 없어. 서버 모델 설정을 확인해 줘.</p>}
          <small className="stitch-model-note">현재 모델 전환은 서버 설정에서 관리돼.</small>
        </div>
      )}

      <footer className="stitch-composer-wrap">
        {error && <p className="stitch-error" role="alert">{error}</p>}
        {storageWarning && <p className="stitch-error">대화를 이 기기에 저장하지 못했어. 브라우저 저장 공간을 확인해 줘.</p>}
        <form className="stitch-composer" onSubmit={(event) => void sendMessage(event)}>
          <textarea ref={composerRef} value={input} rows={1} maxLength={12000} aria-label="메시지 입력" placeholder="메시지를 입력하거나 @로 코드를 참조하세요..." onChange={(event) => { setInput(event.target.value); event.currentTarget.style.height = "auto"; event.currentTarget.style.height = Math.min(event.currentTarget.scrollHeight, 120) + "px"; }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <div className="stitch-composer-tools">
            <div className="stitch-composer-left">
              <button className="stitch-plus-button" type="button" aria-label="추가 기능 메뉴 열기" aria-expanded={plusOpen} onClick={() => { setPlusOpen((v) => !v); setModelOpen(false); }}>＋</button>
              <button className="stitch-model-button" type="button" aria-expanded={modelOpen} onClick={() => { setModelOpen((v) => !v); setPlusOpen(false); if (!models.length) void loadModels(); }}><span>neurology</span>{activeModel?.id ?? "서버 기본 모델"}<span>⌄</span></button>
            </div>
            {isSending ? <button className="stitch-send-button stop" type="button" aria-label="응답 중지" onClick={() => abortRef.current?.abort()}>■</button> : <button className="stitch-send-button" type="submit" disabled={!input.trim()} aria-label="메시지 전송">↑</button>}
          </div>
        </form>
      </footer>

      {sidebarOpen && (
        <div className="stitch-sidebar-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSidebarOpen(false); }}>
          <aside className="stitch-sidebar" aria-label="메인 내비게이션">
            <div className="stitch-sidebar-head"><b><span>⌘</span> Independent AI</b><button className="icon-button" type="button" aria-label="사이드바 닫기" onClick={() => setSidebarOpen(false)}>×</button></div>
            <nav>
              <button type="button" onClick={() => setSidebarOpen(false)}>▧　이미지</button>
              <button type="button" onClick={() => setSidebarOpen(false)}>▤　라이브러리</button>
              <button type="button" onClick={() => setSidebarOpen(false)}>☷　맞춤 설정</button>
              <button type="button" onClick={scrollToAgent}>▣　프로젝트</button>
              <button type="button" onClick={scrollToAgent}>⌘　원격 작업</button>
            </nav>
            <div className="stitch-sidebar-section"><small>고정됨</small><button type="button" onClick={() => setSidebarOpen(false)}>{title}</button><button type="button" onClick={scrollToAgent}>GitHub 저장소 에이전트 작업</button></div>
            <div className="stitch-sidebar-bottom"><button type="button" onClick={startNewChat}>＋　새 채팅</button><span>설정</span></div>
          </aside>
        </div>
      )}
    </main>
  );
}

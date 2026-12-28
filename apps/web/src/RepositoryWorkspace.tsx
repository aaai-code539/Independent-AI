import { useState } from "react";
import "./RepositoryWorkspace.css";

type RepositoryFile = {
  path: string;
};

type ProposedChange = {
  path: string;
  reason: string;
  originalSha?: string;
  originalContent: string;
  proposedContent: string;
};

type ChangeProposal = {
  summary: string;
  changes: ProposedChange[];
  verification: string[];
};

type RepositoryWorkspaceProps = {
  apiBase: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function getApiError(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.message === "string") {
      return body.message;
    }
  } catch (cause) {
    // Keep the fallback when an error response is not JSON.
    void cause;
  }

  return fallback;
}

function parseRepositoryFiles(value: unknown): RepositoryFile[] {
  if (!isRecord(value) || !Array.isArray(value.files)) {
    throw new Error("저장소 파일 목록 응답이 올바르지 않아.");
  }

  return value.files.flatMap((item): RepositoryFile[] => {
    if (isRecord(item) && typeof item.path === "string") {
      return [{ path: item.path }];
    }
    return [];
  });
}

function parseChangeProposal(value: unknown): ChangeProposal {
  if (
    !isRecord(value) ||
    value.status !== "proposal_only" ||
    typeof value.summary !== "string" ||
    !Array.isArray(value.changes) ||
    !Array.isArray(value.verification)
  ) {
    throw new Error("수정안 응답 형식이 올바르지 않아.");
  }

  const changes = value.changes.map((item): ProposedChange => {
    if (
      !isRecord(item) ||
      typeof item.path !== "string" ||
      typeof item.reason !== "string" ||
      typeof item.originalContent !== "string" ||
      typeof item.proposedContent !== "string"
    ) {
      throw new Error("수정안에 올바르지 않은 파일 정보가 포함되어 있어.");
    }

    const change: ProposedChange = {
      path: item.path,
      reason: item.reason,
      originalContent: item.originalContent,
      proposedContent: item.proposedContent,
    };

    if (typeof item.originalSha === "string") {
      change.originalSha = item.originalSha;
    }

    return change;
  });

  if (!value.verification.every((item) => typeof item === "string")) {
    throw new Error("검증 항목 응답 형식이 올바르지 않아.");
  }

  return {
    summary: value.summary,
    changes,
    verification: value.verification,
  };
}

export default function RepositoryWorkspace({
  apiBase,
}: RepositoryWorkspaceProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [owner, setOwner] = useState("aaai-code539");
  const [repository, setRepository] = useState("Independent-AI");
  const [ref, setRef] = useState("main");
  const [files, setFiles] = useState<RepositoryFile[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [task, setTask] = useState("");
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [repositoryError, setRepositoryError] = useState("");
  const [proposalError, setProposalError] = useState("");
  const [proposal, setProposal] = useState<ChangeProposal | null>(null);

  async function connectRepository(): Promise<void> {
    const normalizedOwner = owner.trim();
    const normalizedRepository = repository.trim();
    const normalizedRef = ref.trim();

    if (!normalizedOwner || !normalizedRepository || !normalizedRef) {
      setRepositoryError("GitHub 사용자명, 저장소 이름, 브랜치를 입력해 줘.");
      return;
    }

    setIsLoadingFiles(true);
    setRepositoryError("");
    setProposalError("");
    setProposal(null);
    setFiles([]);
    setSelectedPaths([]);

    try {
      const query = new URLSearchParams({ ref: normalizedRef });
      const response = await fetch(
        `${apiBase}/api/agent/repository/${encodeURIComponent(normalizedOwner)}/${encodeURIComponent(normalizedRepository)}/tree?${query.toString()}`,
      );

      if (!response.ok) {
        throw new Error(await getApiError(response, `저장소 조회 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      const repositoryFiles = parseRepositoryFiles(body);

      setOwner(normalizedOwner);
      setRepository(normalizedRepository);
      setRef(normalizedRef);
      setFiles(repositoryFiles);
      if (repositoryFiles.length === 0) {
        setRepositoryError("이 브랜치에서 읽을 수 있는 파일을 찾지 못했어.");
      }
    } catch (cause) {
      setRepositoryError(
        cause instanceof Error ? cause.message : "저장소를 불러오지 못했어.",
      );
    } finally {
      setIsLoadingFiles(false);
    }
  }

  function invalidateRepositorySelection(): void {
    setFiles([]);
    setSelectedPaths([]);
    setProposal(null);
    setRepositoryError("");
    setProposalError("");
  }

  function togglePath(path: string): void {
    setProposal(null);
    setSelectedPaths((current) => {
      if (current.includes(path)) {
        return current.filter((item) => item !== path);
      }
      if (current.length >= 5) return current;
      return [...current, path];
    });
  }

  async function generateProposal(): Promise<void> {
    if (isGenerating) return;

    if (!task.trim() || selectedPaths.length === 0) {
      setProposalError("수정할 내용과 파일을 먼저 선택해 줘.");
      return;
    }

    setIsGenerating(true);
    setProposalError("");
    setProposal(null);

    try {
      const response = await fetch(`${apiBase}/api/agent/propose-changes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: task.trim(),
          repository: {
            owner: owner.trim(),
            repo: repository.trim(),
            ref: ref.trim(),
          },
          paths: selectedPaths,
        }),
      });

      if (!response.ok) {
        throw new Error(await getApiError(response, `수정안 생성 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      setProposal(parseChangeProposal(body));
    } catch (cause) {
      setProposalError(
        cause instanceof Error ? cause.message : "수정안을 생성하지 못했어.",
      );
    } finally {
      setIsGenerating(false);
    }
  }

  return (
    <section className="repo-workspace">
      <button
        className="repo-toggle"
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
      >
        <span className="repo-toggle-icon">⌘</span>
        <span>GitHub 저장소 작업</span>
        <span className="repo-toggle-hint">
          {files.length > 0 ? `${files.length}개 파일 불러옴` : "저장소 연결"}
        </span>
        <span className="repo-toggle-chevron">{isOpen ? "−" : "+"}</span>
      </button>

      {isOpen && (
        <div className="repo-panel">
          <div className="repo-fields">
            <label>
              GitHub 사용자명
              <input
                value={owner}
                onChange={(event) => {
                  invalidateRepositorySelection();
                  setOwner(event.target.value);
                }}
                disabled={isLoadingFiles || isGenerating}
                maxLength={100}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              저장소
              <input
                value={repository}
                onChange={(event) => {
                  invalidateRepositorySelection();
                  setRepository(event.target.value);
                }}
                disabled={isLoadingFiles || isGenerating}
                maxLength={100}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              브랜치
              <input
                value={ref}
                onChange={(event) => {
                  invalidateRepositorySelection();
                  setRef(event.target.value);
                }}
                disabled={isLoadingFiles || isGenerating}
                maxLength={250}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <button
              className="repo-connect-button"
              type="button"
              onClick={() => void connectRepository()}
              disabled={isLoadingFiles || isGenerating}
            >
              {isLoadingFiles ? "불러오는 중…" : "파일 불러오기"}
            </button>
          </div>

          {repositoryError && <p className="repo-error">{repositoryError}</p>}

          {files.length > 0 && (
            <>
              <div className="repo-file-heading">
                <span>수정할 파일</span>
                <span>{selectedPaths.length}/5 선택</span>
              </div>
              <div className="repo-file-list">
                {files.map((file) => {
                  const checked = selectedPaths.includes(file.path);
                  return (
                    <label className="repo-file-item" key={file.path}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selectedPaths.length >= 5}
                        onChange={() => togglePath(file.path)}
                      />
                      <span>{file.path}</span>
                    </label>
                  );
                })}
              </div>

              <label className="repo-task-label">
                AI에게 시킬 코드 작업
                <textarea
                  value={task}
                  onChange={(event) => {
                    setTask(event.target.value);
                    setProposal(null);
                  }}
                  placeholder="예: 로그인 요청에서 토큰 만료 처리를 수정하고 오류 응답을 명확하게 만들어 줘."
                  maxLength={4000}
                  rows={3}
                />
              </label>

              {proposalError && <p className="repo-error">{proposalError}</p>}

              <button
                className="repo-generate-button"
                type="button"
                onClick={() => void generateProposal()}
                disabled={isGenerating || selectedPaths.length === 0 || !task.trim()}
              >
                {isGenerating ? "AI가 코드를 분석하고 있어…" : "AI 수정안 생성"}
              </button>
            </>
          )}

          {proposal && (
            <div className="proposal-result">
              <div className="proposal-heading">
                <span>수정안 미리보기</span>
                <span className="proposal-readonly">저장 전 · 검토 전용</span>
              </div>
              <p className="proposal-summary">{proposal.summary}</p>

              {proposal.changes.length === 0 ? (
                <p className="proposal-empty">이 작업에서 제안된 파일 변경은 없어.</p>
              ) : (
                proposal.changes.map((change) => (
                  <article className="proposal-file" key={change.path}>
                    <h3>{change.path}</h3>
                    <p>{change.reason}</p>
                    <details>
                      <summary>원본 코드 보기</summary>
                      <pre>{change.originalContent}</pre>
                    </details>
                    <details open>
                      <summary>AI가 제안한 코드 보기</summary>
                      <pre>{change.proposedContent}</pre>
                    </details>
                  </article>
                ))
              )}

              {proposal.verification.length > 0 && (
                <div className="proposal-checks">
                  <strong>다음 검증 항목</strong>
                  <ul>
                    {proposal.verification.map((item, index) => (
                      <li key={`${index}-${item}`}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="proposal-note">
                아직 GitHub에는 아무것도 저장하지 않았어. 자동 테스트와 승인 후 적용 기능은 다음 단계야.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

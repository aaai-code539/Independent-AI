import { useEffect, useState } from "react";
import { loadAgentRuns, saveAgentRuns, type AgentRunRecord } from "./conversation-storage.js";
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

type GitHubSessionStatus = {
  configured: boolean;
  connected: boolean;
  login?: string;
  authMode?: "oauth_app" | "github_app";
  workflowDispatchEnabled?: boolean;
  historyIdentityReady?: boolean;
};

type GitHubWorkflow = {
  id: number;
  name: string;
  path: string;
};

type VerificationCheck = {
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string | null;
};

type VerificationStatus = {
  context: string;
  state: string;
  targetUrl: string | null;
};

type CiDiagnosis = {
  summary: string;
  likelyCauses: string[];
  nextActions: string[];
  confidence: "low" | "medium" | "high";
};

type ServerAgentRun = {
  id: string;
  task: string;
  repository: { owner: string; repo: string; ref: string } | null;
  status: "planning" | "planned" | "failed";
  summary: string | null;
  errorCode: string | null;
};

type AgentPlan = {
  summary: string;
  assumptions: string[];
  steps: Array<{ title: string; description: string; files: string[] }>;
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


function parseServerAgentRuns(value: unknown): ServerAgentRun[] {
  if (!isRecord(value) || !Array.isArray(value.runs)) {
    throw new Error("서버 작업 이력 응답 형식이 올바르지 않아.");
  }

  return value.runs.flatMap((item): ServerAgentRun[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.task !== "string" ||
      !["planning", "planned", "failed"].includes(String(item.status))
    ) {
      return [];
    }

    let repository: ServerAgentRun["repository"] = null;
    if (isRecord(item.repository)) {
      if (
        typeof item.repository.owner === "string" &&
        typeof item.repository.repo === "string" &&
        typeof item.repository.ref === "string"
      ) {
        repository = {
          owner: item.repository.owner,
          repo: item.repository.repo,
          ref: item.repository.ref,
        };
      }
    }

    return [{
      id: item.id,
      task: item.task,
      repository,
      status: item.status as ServerAgentRun["status"],
      summary: typeof item.summary === "string" ? item.summary : null,
      errorCode: typeof item.errorCode === "string" ? item.errorCode : null,
    }];
  });
}

function parseAgentPlan(value: unknown): AgentPlan {
  if (!isRecord(value) || !isRecord(value.plan)) {
    throw new Error("AI 작업 계획 응답 형식이 올바르지 않아.");
  }

  const plan = value.plan;
  if (
    typeof plan.summary !== "string" ||
    !Array.isArray(plan.assumptions) ||
    !Array.isArray(plan.steps) ||
    !Array.isArray(plan.verification)
  ) {
    throw new Error("AI 작업 계획에 필수 항목이 없어.");
  }

  const steps = plan.steps.map((item): AgentPlan["steps"][number] => {
    if (
      !isRecord(item) ||
      typeof item.title !== "string" ||
      typeof item.description !== "string" ||
      !Array.isArray(item.files) ||
      !item.files.every((path) => typeof path === "string")
    ) {
      throw new Error("AI 작업 단계 형식이 올바르지 않아.");
    }

    return {
      title: item.title,
      description: item.description,
      files: item.files,
    };
  });

  if (
    !plan.assumptions.every((item) => typeof item === "string") ||
    !plan.verification.every((item) => typeof item === "string")
  ) {
    throw new Error("AI 작업 계획의 설명 또는 검증 항목이 올바르지 않아.");
  }

  return {
    summary: plan.summary,
    assumptions: plan.assumptions,
    steps,
    verification: plan.verification,
  };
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
  const [agentRuns, setAgentRuns] = useState<AgentRunRecord[]>(loadAgentRuns);
  const [agentHistoryWarning, setAgentHistoryWarning] = useState(false);
  const [serverAgentRuns, setServerAgentRuns] = useState<ServerAgentRun[]>([]);
  const [serverHistoryError, setServerHistoryError] = useState("");
  const [isLoadingServerHistory, setIsLoadingServerHistory] = useState(false);
  const [serverHistoryRefreshKey, setServerHistoryRefreshKey] = useState(0);
  const [agentPlan, setAgentPlan] = useState<AgentPlan | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [planningError, setPlanningError] = useState("");
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [repositoryError, setRepositoryError] = useState("");
  const [proposalError, setProposalError] = useState("");
  const [proposal, setProposal] = useState<ChangeProposal | null>(null);
  const [githubSession, setGitHubSession] = useState<GitHubSessionStatus>({ configured: false, connected: false });
  const [isApplying, setIsApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [pullRequestUrl, setPullRequestUrl] = useState("");
  const [pullRequestNumber, setPullRequestNumber] = useState<number | null>(null);
  const [verificationState, setVerificationState] = useState<"pending" | "success" | "failure" | "no_checks" | null>(null);
  const [verificationChecks, setVerificationChecks] = useState<VerificationCheck[]>([]);
  const [verificationStatuses, setVerificationStatuses] = useState<VerificationStatus[]>([]);
  const [hasLoadedChecks, setHasLoadedChecks] = useState(false);
  const [isLoadingChecks, setIsLoadingChecks] = useState(false);
  const [verificationError, setVerificationError] = useState("");
  const [ciDiagnosis, setCiDiagnosis] = useState<CiDiagnosis | null>(null);
  const [isDiagnosing, setIsDiagnosing] = useState(false);
  const [diagnosisError, setDiagnosisError] = useState("");
  const [availableWorkflows, setAvailableWorkflows] = useState<GitHubWorkflow[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [workflowInputsJson, setWorkflowInputsJson] = useState("{}");
  const [isLoadingWorkflows, setIsLoadingWorkflows] = useState(false);
  const [isDispatchingWorkflow, setIsDispatchingWorkflow] = useState(false);
  const [workflowDispatchError, setWorkflowDispatchError] = useState("");
  const [workflowDispatchMessage, setWorkflowDispatchMessage] = useState("");


  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setAgentHistoryWarning(!saveAgentRuns(agentRuns));
    }, 250);

    return () => window.clearTimeout(timeoutId);
  }, [agentRuns]);

  useEffect(() => {
    const controller = new AbortController();

    async function loadGitHubSession(): Promise<void> {
      try {
        const response = await fetch(`${apiBase}/api/agent/github/session`, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) return;

        const body: unknown = await response.json();
        if (isRecord(body) && typeof body.configured === "boolean" && typeof body.connected === "boolean") {
          setGitHubSession({
            configured: body.configured,
            connected: body.connected,
            login: typeof body.login === "string" ? body.login : undefined,
            authMode: body.authMode === "github_app" ? "github_app" : "oauth_app",
            workflowDispatchEnabled: body.workflowDispatchEnabled === true,
            historyIdentityReady: body.historyIdentityReady === true,
          });
        }
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") return;
      }
    }

    void loadGitHubSession();
    return () => controller.abort();
  }, [apiBase]);

  useEffect(() => {
    if (!githubSession.connected || !githubSession.historyIdentityReady) {
      setServerAgentRuns([]);
      setServerHistoryError("");
      setIsLoadingServerHistory(false);
      return;
    }

    const controller = new AbortController();

    async function loadServerAgentHistory(): Promise<void> {
      setIsLoadingServerHistory(true);
      setServerHistoryError("");

      try {
        const response = await fetch(`${apiBase}/api/agent/runs?limit=30`, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(await getApiError(response, `서버 작업 이력 조회 실패 (${response.status})`));
        }

        const body: unknown = await response.json();
        setServerAgentRuns(parseServerAgentRuns(body));
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") return;
        setServerHistoryError(
          cause instanceof Error ? cause.message : "서버 작업 이력을 불러오지 못했어.",
        );
      } finally {
        if (!controller.signal.aborted) setIsLoadingServerHistory(false);
      }
    }

    void loadServerAgentHistory();
    return () => controller.abort();
  }, [
    apiBase,
    githubSession.connected,
    githubSession.historyIdentityReady,
    serverHistoryRefreshKey,
  ]);

  useEffect(() => {
    if (
      !pullRequestNumber ||
      !pullRequestUrl ||
      verificationState !== "pending" ||
      isLoadingChecks
    ) {
      return;
    }

    const delayMs = hasLoadedChecks ? 15000 : 1000;
    const timeoutId = window.setTimeout(() => {
      void refreshPullRequestChecks();
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [
    pullRequestNumber,
    pullRequestUrl,
    verificationState,
    isLoadingChecks,
    hasLoadedChecks,
  ]);

  function clearAgentPlan(): void {
    setAgentPlan(null);
    setPlanningError("");
  }

  function clearPullRequestResult(): void {
    setApplyError("");
    setPullRequestUrl("");
    setPullRequestNumber(null);
    setVerificationState(null);
    setVerificationChecks([]);
    setVerificationStatuses([]);
    setHasLoadedChecks(false);
    setVerificationError("");
    setAvailableWorkflows([]);
    setSelectedWorkflowId("");
    setWorkflowDispatchError("");
    setWorkflowDispatchMessage("");
  }

  async function createAgentPlan(): Promise<void> {
    if (isPlanning) return;
    if (!task.trim() || files.length === 0) {
      setPlanningError("저장소 파일을 불러오고 작업 내용을 입력해 줘.");
      return;
    }

    const now = new Date().toISOString();
    const runId = crypto.randomUUID();
    const run: AgentRunRecord = {
      id: runId,
      task: task.trim(),
      owner: owner.trim(),
      repository: repository.trim(),
      ref: ref.trim(),
      status: "planning",
      createdAt: now,
      updatedAt: now,
    };

    setAgentRuns((current) => [...current, run].slice(-30));
    setIsPlanning(true);
    setPlanningError("");
    setAgentPlan(null);
    setProposal(null);
    setProposalError("");
    clearPullRequestResult();

    try {
      const response = await fetch(`${apiBase}/api/agent/plan`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: task.trim(),
          repository: {
            owner: owner.trim(),
            repo: repository.trim(),
            ref: ref.trim(),
          },
        }),
      });

      if (!response.ok) {
        throw new Error(await getApiError(response, `작업 분석 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      const plan = parseAgentPlan(body);
      setServerHistoryRefreshKey((current) => current + 1);
      const availablePaths = new Set(files.map((file) => file.path));
      const recommendedPaths = [...new Set(plan.steps.flatMap((step) => step.files))]
        .filter((path) => availablePaths.has(path))
        .slice(0, 5);

      setAgentPlan(plan);
      setSelectedPaths(recommendedPaths);
      setAgentRuns((current) => current.map((item) =>
        item.id === runId
          ? { ...item, status: "planned", summary: plan.summary, updatedAt: new Date().toISOString() }
          : item
      ));
      if (recommendedPaths.length === 0) {
        setPlanningError("계획은 만들었지만 파일 목록과 일치하는 경로를 찾지 못했어. 아래 목록에서 파일을 직접 선택해 줘.");
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "작업 계획을 만들지 못했어.";
      setPlanningError(message);
      setAgentRuns((current) => current.map((item) =>
        item.id === runId
          ? { ...item, status: "failed", error: message.slice(0, 500), updatedAt: new Date().toISOString() }
          : item
      ));
    } finally {
      setIsPlanning(false);
    }
  }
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
    clearAgentPlan();
    clearPullRequestResult();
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
    clearAgentPlan();
    clearPullRequestResult();
    setFiles([]);
    setSelectedPaths([]);
    setProposal(null);
    setRepositoryError("");
    setProposalError("");
  }

  function togglePath(path: string): void {
    clearPullRequestResult();
    setProposal(null);
    setSelectedPaths((current) => {
      if (current.includes(path)) {
        return current.filter((item) => item !== path);
      }
      if (current.length >= 5) return current;
      return [...current, path];
    });
  }

  async function generateProposal(taskInput = task): Promise<void> {
    if (isGenerating) return;
    const normalizedTask = taskInput.trim();

    if (!normalizedTask || selectedPaths.length === 0) {
      setProposalError("수정할 내용과 파일을 먼저 선택해 줘.");
      return;
    }

    setIsGenerating(true);
    setProposalError("");
    setProposal(null);
    clearPullRequestResult();

    try {
      const response = await fetch(`${apiBase}/api/agent/propose-changes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: normalizedTask,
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



  async function generateRepairProposal(): Promise<void> {
    if (!ciDiagnosis || isGenerating || isDiagnosing) return;

    const repairTask = [
      task.trim(),
      "GitHub Actions 검증 실패를 수정해 줘.",
      `실패 분석 요약: ${ciDiagnosis.summary}`,
      "가능한 원인:",
      ...ciDiagnosis.likelyCauses.map((item) => `- ${item}`),
      "권장 조치:",
      ...ciDiagnosis.nextActions.map((item) => `- ${item}`),
      "추측을 사실로 취급하지 말고, 선택한 파일 안에서 확인 가능한 문제만 수정해 줘.",
    ].filter(Boolean).join("\n\n").slice(0, 4000);

    setTask(repairTask);
    setProposalError("");
    await generateProposal(repairTask);
  }

  async function applyProposal(): Promise<void> {
    if (!proposal || proposal.changes.length === 0 || isApplying) return;

    const missingSha = proposal.changes.some(
      (change) => !change.originalSha || !/^[a-f0-9]{40}$/i.test(change.originalSha),
    );
    if (missingSha) {
      setApplyError("원본 파일 SHA가 없어 변경사항을 안전하게 적용할 수 없어. 수정안을 새로 생성해 줘.");
      return;
    }

    const confirmed = window.confirm(
      "선택한 코드 변경사항을 새 GitHub 브랜치에 적용하고 Draft Pull Request를 만들까? 원본 브랜치에는 직접 반영되지 않아.",
    );
    if (!confirmed) return;

    setIsApplying(true);
    setApplyError("");
    setPullRequestUrl("");

    try {
      const response = await fetch(`${apiBase}/api/agent/apply-changes`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          owner: owner.trim(),
          repo: repository.trim(),
          baseRef: ref.trim(),
          task: task.trim(),
          summary: proposal.summary,
          changes: proposal.changes.map((change) => ({
            path: change.path,
            originalSha: change.originalSha,
            content: change.proposedContent,
          })),
        }),
      });

      if (!response.ok) {
        throw new Error(await getApiError(response, `GitHub 적용 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      if (
        !isRecord(body) ||
        body.status !== "pull_request_created" ||
        !isRecord(body.pullRequest) ||
        typeof body.pullRequest.url !== "string" ||
        typeof body.pullRequest.number !== "number"
      ) {
        throw new Error("GitHub 응답에서 Pull Request 정보를 찾지 못했어.");
      }

      setPullRequestUrl(body.pullRequest.url);
      setPullRequestNumber(body.pullRequest.number);
      setVerificationState("pending");
      setHasLoadedChecks(false);
      void loadAvailableWorkflows();
    } catch (cause) {
      setApplyError(cause instanceof Error ? cause.message : "GitHub에 변경사항을 적용하지 못했어.");
    } finally {
      setIsApplying(false);
    }
  }


  async function loadAvailableWorkflows(): Promise<void> {
    setIsLoadingWorkflows(true);
    setWorkflowDispatchError("");
    setWorkflowDispatchMessage("");
    try {
      const response = await fetch(
        `${apiBase}/api/agent/github/repository/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repository.trim())}/workflows`,
        { credentials: "include" },
      );
      if (!response.ok) {
        throw new Error(await getApiError(response, `워크플로 목록 조회 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      if (!isRecord(body) || !Array.isArray(body.workflows)) {
        throw new Error("GitHub 워크플로 목록 응답 형식이 올바르지 않아.");
      }

      const workflows = body.workflows.flatMap((item): GitHubWorkflow[] => {
        if (
          !isRecord(item) ||
          typeof item.id !== "number" ||
          typeof item.name !== "string" ||
          typeof item.path !== "string"
        ) {
          return [];
        }
        return [{ id: item.id, name: item.name, path: item.path }];
      });
      setAvailableWorkflows(workflows);
      setSelectedWorkflowId((current) =>
        workflows.some((workflow) => String(workflow.id) === current)
          ? current
          : workflows[0] ? String(workflows[0].id) : "",
      );
      if (workflows.length === 0) {
        setWorkflowDispatchMessage("이 저장소에 활성화된 GitHub Actions 워크플로가 없어.");
      }
    } catch (cause) {
      setWorkflowDispatchError(
        cause instanceof Error ? cause.message : "GitHub 워크플로 목록을 불러오지 못했어.",
      );
    } finally {
      setIsLoadingWorkflows(false);
    }
  }

  async function dispatchSelectedWorkflow(): Promise<void> {
    if (!pullRequestNumber || !selectedWorkflowId || isDispatchingWorkflow) return;

    let workflowInputs: Record<string, string>;
    try {
      const parsed: unknown = JSON.parse(workflowInputsJson);
      if (!isRecord(parsed) || !Object.values(parsed).every((value) => typeof value === "string")) {
        throw new Error("입력값은 문자열만 포함하는 JSON 객체여야 해.");
      }
      workflowInputs = parsed as Record<string, string>;
    } catch (cause) {
      setWorkflowDispatchError(
        cause instanceof Error ? cause.message : "워크플로 입력 JSON을 확인해 줘.",
      );
      return;
    }

    const selected = availableWorkflows.find(
      (workflow) => String(workflow.id) === selectedWorkflowId,
    );
    if (!selected) {
      setWorkflowDispatchError("실행할 워크플로를 다시 선택해 줘.");
      return;
    }

    const confirmed = window.confirm(
      `'${selected.name}' 워크플로를 ${owner}/${repository} 저장소의 Independent AI Draft PR 브랜치에서 실행할까? 저장소가 정의한 코드가 GitHub Actions에서 실행돼.`,
    );
    if (!confirmed) return;

    setIsDispatchingWorkflow(true);
    setWorkflowDispatchError("");
    setWorkflowDispatchMessage("");
    try {
      const response = await fetch(
        `${apiBase}/api/agent/github/repository/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repository.trim())}/pulls/${pullRequestNumber}/dispatch-workflow`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            confirmed: true,
            workflowId: Number(selectedWorkflowId),
            inputs: workflowInputs,
          }),
        },
      );

      if (!response.ok) {
        throw new Error(await getApiError(response, `워크플로 실행 요청 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      if (!isRecord(body) || body.status !== "dispatch_requested") {
        throw new Error("GitHub 워크플로 실행 응답이 올바르지 않아.");
      }

      setWorkflowDispatchMessage(
        `'${selected.name}' 실행 요청을 GitHub에 전달했어. 잠시 후 검사 상태를 새로고침해 줘.`,
      );
      setVerificationState("pending");
      setHasLoadedChecks(false);
      setCiDiagnosis(null);
    } catch (cause) {
      setWorkflowDispatchError(
        cause instanceof Error ? cause.message : "GitHub 워크플로를 실행하지 못했어.",
      );
    } finally {
      setIsDispatchingWorkflow(false);
    }
  }

  async function refreshPullRequestChecks(): Promise<void> {
    if (!pullRequestNumber || isLoadingChecks) return;

    setIsLoadingChecks(true);
    setVerificationError("");
    setCiDiagnosis(null);
    setDiagnosisError("");

    try {
      const response = await fetch(
        `${apiBase}/api/agent/github/repository/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repository.trim())}/pulls/${pullRequestNumber}/checks`,
        { credentials: "include" },
      );

      if (!response.ok) {
        throw new Error(await getApiError(response, `검증 상태 조회 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      if (!isRecord(body) || !["pending", "success", "failure", "no_checks"].includes(String(body.state)) || !Array.isArray(body.checkRuns)) {
        throw new Error("GitHub 검증 응답 형식이 올바르지 않아.");
      }

      const checks = body.checkRuns.flatMap((item): VerificationCheck[] => {
        if (!isRecord(item) || typeof item.name !== "string" || typeof item.status !== "string") return [];
        return [{
          name: item.name,
          status: item.status,
          conclusion: typeof item.conclusion === "string" ? item.conclusion : null,
          htmlUrl: typeof item.htmlUrl === "string" && item.htmlUrl.startsWith("https://github.com/")
            ? item.htmlUrl
            : null,
        }];
      });

      const statuses = Array.isArray(body.statuses)
        ? body.statuses.flatMap((item): VerificationStatus[] => {
            if (!isRecord(item) || typeof item.context !== "string" || typeof item.state !== "string") return [];
            return [{
              context: item.context,
              state: item.state,
              targetUrl: typeof item.targetUrl === "string" && item.targetUrl.startsWith("https://")
                ? item.targetUrl
                : null,
            }];
          })
        : [];

      setVerificationState(body.state as "pending" | "success" | "failure" | "no_checks");
      setVerificationChecks(checks);
      setVerificationStatuses(statuses);
      setHasLoadedChecks(true);
    } catch (cause) {
      setVerificationError(cause instanceof Error ? cause.message : "검증 상태를 불러오지 못했어.");
    } finally {
      setIsLoadingChecks(false);
    }
  }


  async function diagnoseFailedChecks(): Promise<void> {
    if (!pullRequestNumber || verificationState !== "failure" || isDiagnosing) return;

    setIsDiagnosing(true);
    setDiagnosisError("");
    setCiDiagnosis(null);

    try {
      const response = await fetch(
        `${apiBase}/api/agent/github/repository/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repository.trim())}/pulls/${pullRequestNumber}/diagnose`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );

      if (!response.ok) {
        throw new Error(await getApiError(response, `실패 원인 분석 실패 (${response.status})`));
      }

      const body: unknown = await response.json();
      if (!isRecord(body) || !isRecord(body.diagnosis)) {
        throw new Error("AI 진단 응답 형식이 올바르지 않아.");
      }

      const value = body.diagnosis;
      if (
        typeof value.summary !== "string" ||
        !Array.isArray(value.likelyCauses) ||
        !value.likelyCauses.every((item) => typeof item === "string") ||
        !Array.isArray(value.nextActions) ||
        !value.nextActions.every((item) => typeof item === "string") ||
        !["low", "medium", "high"].includes(String(value.confidence))
      ) {
        throw new Error("AI 진단 결과가 검증 형식과 일치하지 않아.");
      }

      setCiDiagnosis({
        summary: value.summary,
        likelyCauses: value.likelyCauses,
        nextActions: value.nextActions,
        confidence: value.confidence as CiDiagnosis["confidence"],
      });
    } catch (cause) {
      setDiagnosisError(cause instanceof Error ? cause.message : "실패 원인을 분석하지 못했어.");
    } finally {
      setIsDiagnosing(false);
    }
  }

  async function disconnectGitHub(): Promise<void> {
    try {
      const response = await fetch(`${apiBase}/api/agent/github/logout`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) throw new Error(await getApiError(response, "GitHub 연결 해제 실패"));
      setGitHubSession((current) => ({ ...current, connected: false, login: undefined }));
    } catch (cause) {
      setApplyError(cause instanceof Error ? cause.message : "GitHub 연결을 해제하지 못했어.");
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
          <div className="github-auth-row">
            {githubSession.connected ? (
              <>
                <span className="github-auth-connected">GitHub 연결됨 · @{githubSession.login}</span>
                <button className="github-auth-button" type="button" onClick={() => void disconnectGitHub()}>연결 해제</button>
              </>
            ) : githubSession.configured ? (
              <a className="github-auth-button" href={`${apiBase}/api/agent/github/oauth/start`}>GitHub 계정 연결</a>
            ) : (
              <span className="github-auth-hint">브랜치 적용 기능을 사용하려면 서버에 GitHub OAuth 설정이 필요해.</span>
            )}
          </div>
          <div className="repo-fields">
            <label>
              GitHub 사용자명
              <input
                value={owner}
                onChange={(event) => {
                  invalidateRepositorySelection();
                  setOwner(event.target.value);
                }}
                disabled={isLoadingFiles || isGenerating || isPlanning || isApplying || isDiagnosing}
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
                disabled={isLoadingFiles || isGenerating || isPlanning || isApplying || isDiagnosing}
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
                disabled={isLoadingFiles || isGenerating || isPlanning || isApplying || isDiagnosing}
                maxLength={250}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <button
              className="repo-connect-button"
              type="button"
              onClick={() => void connectRepository()}
              disabled={isLoadingFiles || isGenerating || isPlanning || isApplying || isDiagnosing}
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
                        disabled={isPlanning || isGenerating || isApplying || isDiagnosing || (!checked && selectedPaths.length >= 5)}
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
                  disabled={isPlanning || isGenerating || isApplying || isDiagnosing}
                  onChange={(event) => {
                    setTask(event.target.value);
                    setProposal(null);
                    clearAgentPlan();
                    clearPullRequestResult();
                  }}
                  placeholder="예: 로그인 요청에서 토큰 만료 처리를 수정하고 오류 응답을 명확하게 만들어 줘."
                  maxLength={4000}
                  rows={3}
                />
              </label>

              {planningError && <p className="repo-error">{planningError}</p>}
              {agentHistoryWarning && (
                <p className="repo-error">작업 이력을 이 기기에 저장하지 못했어. 브라우저 저장 공간을 확인해 줘.</p>
              )}
              {githubSession.connected && githubSession.historyIdentityReady && (
                <div className="agent-history">
                  <div className="agent-history-heading">
                    <strong>계정에 저장된 작업</strong>
                    <button
                      type="button"
                      onClick={() => setServerHistoryRefreshKey((current) => current + 1)}
                      disabled={isLoadingServerHistory}
                    >
                      {isLoadingServerHistory ? "불러오는 중…" : "새로고침"}
                    </button>
                  </div>
                  {serverHistoryError && <p className="repo-error">{serverHistoryError}</p>}
                  {!serverHistoryError && serverAgentRuns.length === 0 && !isLoadingServerHistory && (
                    <p className="agent-history-empty">아직 서버에 저장된 작업이 없어.</p>
                  )}
                  <ul>
                    {serverAgentRuns.map((run) => (
                      <li key={run.id}>
                        <button
                          type="button"
                          className="agent-history-item"
                          onClick={() => {
                            if (run.repository) {
                              setOwner(run.repository.owner);
                              setRepository(run.repository.repo);
                              setRef(run.repository.ref);
                              setFiles([]);
                              setSelectedPaths([]);
                            }
                            setTask(run.task);
                            clearAgentPlan();
                            setProposal(null);
                            setPlanningError("");
                            clearPullRequestResult();
                          }}
                        >
                          <span className={`agent-history-status ${run.status}`}>
                            {run.status === "planning" ? "분석 중" : run.status === "planned" ? "계획 완료" : "실패"}
                          </span>
                          <span className="agent-history-task">{run.task}</span>
                          {run.repository && (
                            <span className="agent-history-repository">
                              {run.repository.owner}/{run.repository.repo} · {run.repository.ref}
                            </span>
                          )}
                          {run.summary && <span className="agent-history-summary">{run.summary}</span>}
                          {run.errorCode && <span className="agent-history-error">{run.errorCode}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {githubSession.connected && !githubSession.historyIdentityReady && (
                <p className="agent-history-empty">
                  계정별 서버 기록을 사용하려면 GitHub 연결을 한 번 해제한 뒤 다시 연결해 줘.
                </p>
              )}
              {agentRuns.length > 0 && (
                <div className="agent-history">
                  <div className="agent-history-heading">
                    <strong>최근 AI 작업</strong>
                    <button type="button" onClick={() => {
                      if (!window.confirm("이 기기에 저장된 AI 작업 이력을 모두 삭제할까?")) return;
                      setAgentRuns([]);
                      setAgentHistoryWarning(false);
                    }}>이력 삭제</button>
                  </div>
                  <ul>
                    {[...agentRuns].reverse().slice(0, 10).map((run) => (
                      <li key={run.id}>
                        <button
                          type="button"
                          className="agent-history-item"
                          onClick={() => {
                            setOwner(run.owner);
                            setRepository(run.repository);
                            setRef(run.ref);
                            setTask(run.task);
                            clearAgentPlan();
                            setProposal(null);
                            setPlanningError("");
                          }}
                        >
                          <span className={`agent-history-status ${run.status}`}>
                            {run.status === "planning" ? "분석 중" : run.status === "planned" ? "계획 완료" : "실패"}
                          </span>
                          <span className="agent-history-task">{run.task}</span>
                          <span className="agent-history-repository">{run.owner}/{run.repository} · {run.ref}</span>
                          {run.summary && <span className="agent-history-summary">{run.summary}</span>}
                          {run.error && <span className="agent-history-error">{run.error}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                className="repo-plan-button"
                type="button"
                onClick={() => void createAgentPlan()}
                disabled={isPlanning || isGenerating || isApplying || isDiagnosing || !task.trim() || files.length === 0}
              >
                {isPlanning ? "AI가 저장소 구조를 분석 중…" : "AI가 작업 분석 · 파일 자동 선택"}
              </button>

              {agentPlan && (
                <div className="agent-plan">
                  <strong>작업 계획</strong>
                  <p>{agentPlan.summary}</p>
                  <ol>
                    {agentPlan.steps.map((step, index) => (
                      <li key={`${step.title}-${index}`}>
                        <b>{step.title}</b>
                        <span>{step.description}</span>
                      </li>
                    ))}
                  </ol>
                  {agentPlan.verification.length > 0 && (
                    <div className="agent-plan-verification">
                      검증 예정: {agentPlan.verification.join(" · ")}
                    </div>
                  )}
                </div>
              )}

              {proposalError && <p className="repo-error">{proposalError}</p>}

              <button
                className="repo-generate-button"
                type="button"
                onClick={() => void generateProposal()}
                disabled={isGenerating || isPlanning || isApplying || isDiagnosing || selectedPaths.length === 0 || !task.trim()}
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
              {applyError && <p className="repo-error">{applyError}</p>}
              {pullRequestUrl && (
                <>
                  <p className="proposal-success">Draft PR 생성 완료 · <a href={pullRequestUrl} target="_blank" rel="noreferrer">GitHub에서 검토하기</a></p>
                  {githubSession.workflowDispatchEnabled && (
                    <div className="workflow-dispatch-panel">
                      <strong>GitHub Actions 직접 실행</strong>
                      <p>저장소에 등록된 활성 워크플로만 실행해. 실행 명령은 GitHub Actions에서 동작하며, 매번 확인이 필요해.</p>
                      <label>
                        실행할 워크플로
                        <select
                          value={selectedWorkflowId}
                          onChange={(event) => setSelectedWorkflowId(event.target.value)}
                          disabled={isLoadingWorkflows || isDispatchingWorkflow || availableWorkflows.length === 0}
                        >
                          {availableWorkflows.length === 0 && <option value="">활성 워크플로 없음</option>}
                          {availableWorkflows.map((workflow) => (
                            <option key={workflow.id} value={String(workflow.id)}>
                              {workflow.name} · {workflow.path}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        워크플로 입력값 JSON (선택)
                        <textarea
                          value={workflowInputsJson}
                          onChange={(event) => setWorkflowInputsJson(event.target.value)}
                          rows={3}
                          maxLength={9000}
                          spellCheck={false}
                          disabled={isDispatchingWorkflow}
                        />
                      </label>
                      <div className="workflow-dispatch-actions">
                        <button type="button" onClick={() => void loadAvailableWorkflows()} disabled={isLoadingWorkflows || isDispatchingWorkflow}>
                          {isLoadingWorkflows ? "워크플로 불러오는 중…" : "목록 새로고침"}
                        </button>
                        <button type="button" onClick={() => void dispatchSelectedWorkflow()} disabled={!selectedWorkflowId || isLoadingWorkflows || isDispatchingWorkflow}>
                          {isDispatchingWorkflow ? "GitHub에 요청 중…" : "확인 후 워크플로 실행"}
                        </button>
                      </div>
                      {workflowDispatchError && <p className="repo-error">{workflowDispatchError}</p>}
                      {workflowDispatchMessage && <p className="proposal-note">{workflowDispatchMessage}</p>}
                    </div>
                  )}
                  {githubSession.connected && !githubSession.workflowDispatchEnabled && (
                    <p className="proposal-note">현재 연결은 기존 OAuth 방식이야. 직접 워크플로 실행을 사용하려면 서버를 GitHub App 모드로 설정하고 다시 연결해야 해.</p>
                  )}
                  <button
                    className="repo-checks-button"
                    type="button"
                    onClick={() => void refreshPullRequestChecks()}
                    disabled={isLoadingChecks}
                  >
                    {isLoadingChecks ? "GitHub Actions 확인 중…" : "테스트·검증 상태 새로고침"}
                  </button>
                  {verificationError && <p className="repo-error">{verificationError}</p>}
                  {verificationState && (
                    <div className="verification-result" aria-live="polite">
                      <strong>
                        {verificationState === "success" ? "검증 통과" : verificationState === "failure" ? "검증 실패" : verificationState === "no_checks" ? "실행된 CI 검사 없음" : "검증 진행 중"}
                      </strong>
                      {verificationChecks.length > 0 && (
                        <ul>
                          {verificationChecks.map((check, index) => (
                            <li key={`${check.name}-${index}`}>
                              <span>{check.name}: {check.conclusion ?? check.status}</span>
                              {check.htmlUrl && <a href={check.htmlUrl} target="_blank" rel="noreferrer">로그 보기</a>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {verificationStatuses.length > 0 && (
                        <ul>
                          {verificationStatuses.map((status, index) => (
                            <li key={`${status.context}-${index}`}>
                              <span>{status.context}: {status.state}</span>
                              {status.targetUrl && <a href={status.targetUrl} target="_blank" rel="noreferrer">세부 정보</a>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {verificationChecks.length === 0 && verificationStatuses.length === 0 && (
                        verificationState === "no_checks" ? (
                          <p>이 PR에서 실행된 GitHub 검사가 없어. 저장소에 Actions 워크플로가 있는지 확인해 줘. 테스트를 실행한 것으로 간주하지 않아.</p>
                        ) : (
                          <p>아직 GitHub 검사 결과가 없어. 잠시 후 다시 확인해 줘.</p>
                        )
                      )}
                    </div>
                  )}
                  {verificationState === "failure" && (
                    <>
                      <button
                        className="repo-diagnose-button"
                        type="button"
                        onClick={() => void diagnoseFailedChecks()}
                        disabled={isDiagnosing}
                      >
                        {isDiagnosing ? "AI가 실패 원인을 분석 중…" : "AI가 실패 원인 분석"}
                      </button>
                      {diagnosisError && <p className="repo-error">{diagnosisError}</p>}
                      {ciDiagnosis && (
                        <div className="ci-diagnosis">
                          <strong>AI 분석 · 신뢰도 {ciDiagnosis.confidence}</strong>
                          <p>{ciDiagnosis.summary}</p>
                          {ciDiagnosis.likelyCauses.length > 0 && (
                            <>
                              <b>가능한 원인</b>
                              <ul>{ciDiagnosis.likelyCauses.map((item, index) => <li key={index}>{item}</li>)}</ul>
                            </>
                          )}
                          {ciDiagnosis.nextActions.length > 0 && (
                            <>
                              <b>다음 조치</b>
                              <ol>{ciDiagnosis.nextActions.map((item, index) => <li key={index}>{item}</li>)}</ol>
                            </>
                          )}
                          <button
                            className="repo-repair-button"
                            type="button"
                            onClick={() => void generateRepairProposal()}
                            disabled={isGenerating || isDiagnosing || selectedPaths.length === 0}
                          >
                            실패 분석을 바탕으로 수정안 생성
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
              {proposal.changes.length > 0 && (
                <button
                  className="repo-apply-button"
                  type="button"
                  onClick={() => void applyProposal()}
                  disabled={isApplying || !githubSession.connected || Boolean(pullRequestUrl)}
                >
                  {isApplying ? "새 브랜치와 PR 생성 중…" : pullRequestUrl ? "Pull Request 생성 완료" : "검토 완료 · 새 브랜치에 적용"}
                </button>
              )}
              <p className="proposal-note">
                적용 전 원본 파일 SHA를 다시 확인해. 파일이 바뀌었다면 적용을 거부하고 새 수정안을 요청해. 변경은 Draft Pull Request로만 제출돼.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

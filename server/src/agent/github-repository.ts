const GITHUB_API = "https://api.github.com";
const MAX_TREE_ITEMS = 5000;
const MAX_FILE_BYTES = 200_000;

export type RepositoryFile = {
  path: string;
  size: number;
  sha: string;
};

function validateRepositoryPart(value: string, label: string): string {
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(value) || value === "." || value === "..") {
    throw new Error(`Invalid GitHub ${label}.`);
  }

  return value;
}

export function validateRepositoryPath(value: string): string {
  const path = value.trim();

  if (
    path.length === 0 ||
    path.length > 500 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => part === "." || part === ".." || part.length === 0) ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    throw new Error("Invalid repository file path.");
  }

  return path;
}

function createHeaders(): HeadersInit {
  return {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
}

async function githubGet(url: string): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    headers: createHeaders(),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`GitHub API request failed with status ${response.status}.`);
  }

  return response.json();
}

export async function listRepositoryFiles(
  ownerInput: string,
  repoInput: string,
  refInput = "HEAD",
): Promise<RepositoryFile[]> {
  const owner = validateRepositoryPart(ownerInput, "owner");
  const repository = validateRepositoryPart(repoInput, "repository");
  const ref = refInput.trim();

  if (ref.length === 0 || ref.length > 250 || /[\u0000-\u001f\u007f]/.test(ref)) {
    throw new Error("Invalid Git reference.");
  }

  let branch = ref;

  if (branch === "HEAD") {
    const repositoryInfo: unknown = await githubGet(
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`,
    );

    if (
      typeof repositoryInfo !== "object" ||
      repositoryInfo === null ||
      !("default_branch" in repositoryInfo) ||
      typeof repositoryInfo.default_branch !== "string"
    ) {
      throw new Error("GitHub did not return the repository default branch.");
    }

    branch = repositoryInfo.default_branch;
  }

  const branchInfo: unknown = await githubGet(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/branches/${encodeURIComponent(branch)}`,
  );

  if (
    typeof branchInfo !== "object" ||
    branchInfo === null ||
    !("commit" in branchInfo) ||
    typeof branchInfo.commit !== "object" ||
    branchInfo.commit === null ||
    !("commit" in branchInfo.commit) ||
    typeof branchInfo.commit.commit !== "object" ||
    branchInfo.commit.commit === null ||
    !("tree" in branchInfo.commit.commit) ||
    typeof branchInfo.commit.commit.tree !== "object" ||
    branchInfo.commit.commit.tree === null ||
    !("sha" in branchInfo.commit.commit.tree) ||
    typeof branchInfo.commit.commit.tree.sha !== "string"
  ) {
    throw new Error("GitHub did not return the repository tree SHA.");
  }

  const treeSha = branchInfo.commit.commit.tree.sha;
  const url = new URL(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/git/trees/${encodeURIComponent(treeSha)}`,
  );
  url.searchParams.set("recursive", "1");

  const raw: unknown = await githubGet(url.toString());

  if (
    typeof raw !== "object" ||
    raw === null ||
    !("tree" in raw) ||
    !Array.isArray(raw.tree)
  ) {
    throw new Error("GitHub returned an invalid repository tree.");
  }

  const files: RepositoryFile[] = [];

  for (const item of raw.tree.slice(0, MAX_TREE_ITEMS)) {
    if (
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      item.type === "blob" &&
      "path" in item &&
      typeof item.path === "string" &&
      "size" in item &&
      typeof item.size === "number" &&
      "sha" in item &&
      typeof item.sha === "string"
    ) {
      files.push({
        path: item.path,
        size: item.size,
        sha: item.sha,
      });
    }
  }

  return files;
}

export async function readRepositoryFile(
  ownerInput: string,
  repoInput: string,
  pathInput: string,
  refInput = "HEAD",
): Promise<{ path: string; content: string; size: number; sha: string }> {
  const owner = validateRepositoryPart(ownerInput, "owner");
  const repository = validateRepositoryPart(repoInput, "repository");
  const path = validateRepositoryPath(pathInput);
  const ref = refInput.trim();

  if (ref.length === 0 || ref.length > 250 || /[\u0000-\u001f\u007f]/.test(ref)) {
    throw new Error("Invalid Git reference.");
  }

  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const url = new URL(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/contents/${encodedPath}`,
  );
  url.searchParams.set("ref", ref);

  const raw: unknown = await githubGet(url.toString());

  if (
    typeof raw !== "object" ||
    raw === null ||
    !("type" in raw) ||
    raw.type !== "file" ||
    !("encoding" in raw) ||
    raw.encoding !== "base64" ||
    !("content" in raw) ||
    typeof raw.content !== "string" ||
    !("size" in raw) ||
    typeof raw.size !== "number" ||
    !("sha" in raw) ||
    typeof raw.sha !== "string"
  ) {
    throw new Error("GitHub returned an unsupported file response.");
  }

  if (raw.size > MAX_FILE_BYTES) {
    throw new Error("Repository file is too large to read (limit: 200 KB).");
  }

  const content = Buffer.from(raw.content.replace(/\s/g, ""), "base64").toString("utf8");

  return { path, content, size: raw.size, sha: raw.sha };
}

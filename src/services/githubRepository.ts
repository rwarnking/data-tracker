import {
  decryptDatabaseIndex,
  decryptDatabaseWithContext,
  encryptDatabase,
} from "./encryptedDatabase";
import {
  createEncryptionContext,
  parseEncryptionEnvelope,
  type EncryptionContext,
} from "./encryption";
import { createDatabaseSnapshot } from "./database";
import type { DatabaseSnapshot } from "../types/database";
import type { GitHubRepositoryAddress } from "../types/github";

const API_BASE_URL = "https://api.github.com";
const API_VERSION = "2022-11-28";
const READ_CONCURRENCY = 6;

interface GitHubRepositoryResponse {
  default_branch: string | null;
  size: number;
}

interface GitHubReferenceResponse {
  object: { sha: string };
}

interface GitHubFileResponse {
  type: string;
  encoding: string;
  content: string;
  sha?: string;
}

interface GitHubBlobContentResponse {
  encoding: string;
  content: string;
}

interface GitHubCommitResponse {
  sha: string;
  tree: { sha: string };
}

interface GitHubBlobResponse {
  sha: string;
}

interface GitHubTreeResponse {
  sha: string;
}

export interface RemoteDatabaseRead {
  commitSha: string;
  snapshot: DatabaseSnapshot;
  trackerFileIds: Record<string, string>;
  context: EncryptionContext;
}

export interface RemoteDatabaseCommit {
  commitSha: string;
  trackerFileIds: Record<string, string>;
}

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`GitHub API request failed (${status}): ${detail}`);
    this.name = "GitHubApiError";
  }
}

export class GitHubConflictError extends Error {
  constructor(message = "The remote main branch changed. Local changes were kept; refresh before retrying.") {
    super(message);
    this.name = "GitHubConflictError";
  }
}

export function parseGitHubRepositoryUrl(value: string): GitHubRepositoryAddress {
  const input = value.trim();
  let owner: string;
  let repository: string;

  if (!input.includes("://")) {
    const parts = input.split("/");
    if (parts.length !== 2) {
      throw new TypeError("Enter a GitHub URL or owner/repository.");
    }
    [owner, repository] = parts;
  } else {
    let url: URL;
    try {
      url = new URL(input);
    } catch (error) {
      throw new TypeError("Enter a valid GitHub repository URL.", { cause: error });
    }
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== "github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new TypeError("Only https://github.com/{owner}/{repository} URLs are supported.");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2) {
      throw new TypeError("The GitHub URL must point directly to a repository.");
    }
    [owner, repository] = parts;
  }

  repository = repository.replace(/\.git$/i, "");
  if (
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner) ||
    !/^[A-Za-z0-9_.-]+$/.test(repository) ||
    repository === "." ||
    repository === ".."
  ) {
    throw new TypeError("The GitHub repository owner or name is invalid.");
  }

  return {
    id: `${owner}/${repository}`.toLowerCase(),
    owner,
    repository,
    url: `https://github.com/${owner}/${repository}`,
  };
}

export class GitHubRepository {
  private readonly basePath: string;

  constructor(
    private readonly address: GitHubRepositoryAddress,
    token: string,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    if (!token.trim()) {
      throw new TypeError("Enter a GitHub fine-grained personal access token.");
    }
    this.token = token;
    this.basePath = `/repos/${encodeURIComponent(address.owner)}/${encodeURIComponent(address.repository)}`;
  }

  async readDatabase(passphrase: string): Promise<RemoteDatabaseRead | null> {
    const head = await this.getMainHead();
    if (!head) {
      return null;
    }

    const metadataEnvelope = await this.readDatabaseMetadata(head.sha);
    const envelope = parseEncryptionEnvelope(metadataEnvelope);
    const context = await createEncryptionContext(passphrase, envelope.kdf.salt);
    return this.readDatabaseAtHead(head.sha, metadataEnvelope, context);
  }

  async readDatabaseWithContext(
    context: EncryptionContext,
  ): Promise<RemoteDatabaseRead | null> {
    const head = await this.getMainHead();
    if (!head) {
      return null;
    }
    const metadataEnvelope = await this.readDatabaseMetadata(head.sha);
    return this.readDatabaseAtHead(head.sha, metadataEnvelope, context);
  }

  private async readDatabaseAtHead(
    headSha: string,
    metadataEnvelope: string,
    context: EncryptionContext,
  ): Promise<RemoteDatabaseRead> {
    const index = await decryptDatabaseIndex(metadataEnvelope, context);
    const trackerFiles: Record<string, string> = {};
    for (let offset = 0; offset < index.trackers.length; offset += READ_CONCURRENCY) {
      const batch = index.trackers.slice(offset, offset + READ_CONCURRENCY);
      const contents = await Promise.all(
        batch.map(({ fileId }) => this.readTextFile(`${fileId}.enc`, headSha)),
      );
      batch.forEach(({ fileId }, position) => {
        trackerFiles[`${fileId}.enc`] = contents[position];
      });
    }

    const decrypted = await decryptDatabaseWithContext(
      metadataEnvelope,
      trackerFiles,
      context,
    );
    return {
      commitSha: headSha,
      snapshot: decrypted.snapshot,
      trackerFileIds: decrypted.trackerFileIds,
      context,
    };
  }

  private async readDatabaseMetadata(headSha: string): Promise<string> {
    try {
      return await this.readTextFile("database.enc", headSha);
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) {
        throw new Error(
          "This repository is not a Daymark database: main/database.enc is missing. No repository files were changed.",
        );
      }
      throw error;
    }
  }

  async createDatabase(
    snapshot: DatabaseSnapshot,
    context: EncryptionContext,
  ): Promise<RemoteDatabaseCommit> {
    const bundle = await encryptDatabase(snapshot, context);
    const initialBundle = snapshot.trackers.length
      ? await encryptDatabase(createDatabaseSnapshot(snapshot.timezone), context)
      : bundle;
    const head = await this.getMainHead();
    if (head) {
      throw new Error("This repository already has a main branch; it was not changed.");
    }

    const result = await this.request<{ commit: { sha: string } }>(
      `${this.basePath}/contents/database.enc`,
      {
        method: "PUT",
        body: JSON.stringify({
          message: "Initialize Daymark database",
          content: btoa(initialBundle.metadata),
          branch: "main",
        }),
      },
    );
    if (!result?.commit || typeof result.commit.sha !== "string" || !result.commit.sha) {
      throw new Error(
        "GitHub did not return the initial commit ID. Reconnect to check the database before retrying.",
      );
    }

    if (snapshot.trackers.length === 0 && snapshot.events.length === 0) {
      return { commitSha: result.commit.sha, trackerFileIds: {} };
    }

    try {
      return await this.commitDatabase(
        snapshot,
        context,
        result.commit.sha,
        {},
        "Add Daymark tracker data",
      );
    } catch (error) {
      throw new Error(
        "The empty database was created, but tracker data was not committed. Local changes were kept; reconnect to retry.",
        { cause: error },
      );
    }
  }

  async commitDatabase(
    snapshot: DatabaseSnapshot,
    context: EncryptionContext,
    expectedHeadSha: string,
    existingFileIds: Readonly<Record<string, string>>,
    message: string,
  ): Promise<RemoteDatabaseCommit> {
    const head = await this.getMainHead();
    if (!head) {
      throw new GitHubConflictError("The main branch no longer exists. Local changes were kept.");
    }
    if (head.sha !== expectedHeadSha) {
      throw new GitHubConflictError();
    }

    const bundle = await encryptDatabase(snapshot, context, existingFileIds);
    const index = await decryptDatabaseIndex(bundle.metadata, context);
    const commitSha = await this.createCommit(bundle, head.sha, message);

    try {
      await this.request<GitHubReferenceResponse>(`${this.basePath}/git/refs/heads/main`, {
        method: "PATCH",
        body: JSON.stringify({ sha: commitSha, force: false }),
      });
    } catch (error) {
      if (isReferenceConflict(error)) {
        throw new GitHubConflictError(
          `The remote main branch rejected the update (${error.detail}). Local changes were kept.`,
        );
      }
      throw error;
    }

    return {
      commitSha,
      trackerFileIds: fileIdsFromIndex(index),
    };
  }

  private async getMainHead(): Promise<{ sha: string } | null> {
    const repository = await this.request<GitHubRepositoryResponse>(this.basePath);
    if (repository.default_branch && repository.default_branch !== "main") {
      throw new Error(
        `This repository uses "${repository.default_branch}" as its default branch. Daymark only supports main; no files were changed.`,
      );
    }

    try {
      const ref = await this.request<GitHubReferenceResponse>(
        `${this.basePath}/git/ref/heads/main`,
      );
      return { sha: ref.object.sha };
    } catch (error) {
      if (
        !(error instanceof GitHubApiError) ||
        (error.status !== 404 &&
          !(error.status === 409 &&
            repository.size === 0 &&
            error.detail === "Git Repository is empty."))
      ) {
        throw error;
      }
    }

    let commits: unknown[];
    try {
      commits = await this.request<unknown[]>(`${this.basePath}/commits?per_page=1`);
    } catch (error) {
      if (
        error instanceof GitHubApiError &&
        error.status === 409 &&
        error.detail === "Git Repository is empty." &&
        repository.size === 0
      ) {
        return null;
      }
      throw error;
    }

    if (commits.length === 0 && repository.size === 0) {
      return null;
    }
    throw new Error(
      "This repository is not empty but has no main branch. Daymark will not modify it.",
    );
  }

  private async readTextFile(path: string, ref: string): Promise<string> {
    const query = new URLSearchParams({ ref });
    const file = await this.request<GitHubFileResponse>(
      `${this.basePath}/contents/${encodeURIComponent(path)}?${query.toString()}`,
    );
    if (file.type === "file" && file.encoding === "none" && file.sha) {
      // The contents API omits the body of files larger than 1 MB; blobs allow up to 100 MB.
      const blob = await this.request<GitHubBlobContentResponse>(
        `${this.basePath}/git/blobs/${encodeURIComponent(file.sha)}`,
      );
      if (blob.encoding !== "base64") {
        throw new TypeError(`Repository file ${path} has an unsupported format.`);
      }
      return decodeUtf8Base64(blob.content);
    }
    if (file.type !== "file" || file.encoding !== "base64") {
      throw new TypeError(`Repository file ${path} has an unsupported format.`);
    }
    return decodeUtf8Base64(file.content);
  }

  private async createCommit(
    bundle: { metadata: string; trackerFiles: Record<string, string> },
    parentSha: string | null,
    message: string,
  ): Promise<string> {
    const files = {
      "database.enc": bundle.metadata,
      ...bundle.trackerFiles,
    };
    const tree = [];
    for (const [path, content] of Object.entries(files)) {
      const blob = await this.request<GitHubBlobResponse>(`${this.basePath}/git/blobs`, {
        method: "POST",
        body: JSON.stringify({ content, encoding: "utf-8" }),
      });
      tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
    }

    let baseTree: string | undefined;
    if (parentSha) {
      const parent = await this.request<GitHubCommitResponse>(
        `${this.basePath}/git/commits/${encodeURIComponent(parentSha)}`,
      );
      baseTree = parent.tree.sha;
    }
    const treeResponse = await this.request<GitHubTreeResponse>(
      `${this.basePath}/git/trees`,
      {
        method: "POST",
        body: JSON.stringify({
          ...(baseTree ? { base_tree: baseTree } : {}),
          tree,
        }),
      },
    );
    const commit = await this.request<GitHubCommitResponse>(
      `${this.basePath}/git/commits`,
      {
        method: "POST",
        body: JSON.stringify({
          message,
          tree: treeResponse.sha,
          parents: parentSha ? [parentSha] : [],
        }),
      },
    );
    return commit.sha;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${API_BASE_URL}${path}`, {
        ...init,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.getToken()}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": API_VERSION,
          ...init.headers,
        },
      });
    } catch (error) {
      throw new Error("Could not reach the GitHub API.", { cause: error });
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (!response.ok) {
        throw new GitHubApiError(response.status, response.statusText || "Request failed.");
      }
      throw new Error("GitHub returned an invalid response.", { cause: error });
    }
    if (!response.ok) {
      const message =
        isRecord(body) && typeof body.message === "string"
          ? body.message
          : response.statusText || "Request failed.";
      throw new GitHubApiError(response.status, message);
    }
    return body as T;
  }

  private getToken(): string {
    return this.token;
  }

  private readonly token: string;
}

function decodeUtf8Base64(value: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError("GitHub returned empty or invalid file contents.");
  }
  let binary: string;
  try {
    binary = atob(value.replace(/\s/g, ""));
  } catch (error) {
    throw new TypeError("GitHub returned invalid base64 file contents.", { cause: error });
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new TypeError("GitHub file contents are not valid UTF-8.", { cause: error });
  }
}

function fileIdsFromIndex(
  index: Awaited<ReturnType<typeof decryptDatabaseIndex>>,
): Record<string, string> {
  return Object.fromEntries(
    index.trackers.map(({ tracker, fileId }) => [tracker.id, fileId]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReferenceConflict(error: unknown): error is GitHubApiError {
  if (!(error instanceof GitHubApiError)) {
    return false;
  }
  if (error.status === 409) {
    return true;
  }
  return (
    error.status === 422 &&
    /not a fast forward|fast-forward|reference.+already exists|already exists/i.test(
      error.detail,
    )
  );
}

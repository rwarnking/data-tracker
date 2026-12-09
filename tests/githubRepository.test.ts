import { describe, expect, it } from "vitest";
import { createDatabaseSnapshot } from "../src/services/database";
import { createEncryptionContext } from "../src/services/encryption";
import {
  GitHubConflictError,
  GitHubApiError,
  GitHubRepository,
  parseGitHubRepositoryUrl,
} from "../src/services/githubRepository";
import type { GitHubRepositoryAddress } from "../src/types/github";

const address: GitHubRepositoryAddress = {
  id: "owner/private",
  owner: "owner",
  repository: "private",
  url: "https://github.com/owner/private",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GitHub repository integration", () => {
  it("accepts only direct GitHub repository addresses", () => {
    expect(parseGitHubRepositoryUrl(" https://github.com/Owner/repo.git ")).toEqual({
      id: "owner/repo",
      owner: "Owner",
      repository: "repo",
      url: "https://github.com/Owner/repo",
    });
    expect(parseGitHubRepositoryUrl("owner/repo").id).toBe("owner/repo");
    expect(() => parseGitHubRepositoryUrl("http://github.com/owner/repo")).toThrow(
      /only https/i,
    );
    expect(() => parseGitHubRepositoryUrl("https://github.com/owner/repo/tree/main")).toThrow(
      /point directly/i,
    );
  });

  it("refuses a non-empty repository without database.enc and performs no writes", async () => {
    const writes: string[] = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      if (init?.method && init.method !== "GET") {
        writes.push(init.method);
      }
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 2 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "main-sha" } });
      }
      if (url.includes("/contents/database.enc?")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });

    await expect(repository.readDatabase("passphrase")).rejects.toThrow(
      /main\/database\.enc is missing/i,
    );
    expect(writes).toEqual([]);
  });

  it("rejects stale commits before creating Git objects", async () => {
    const writes: string[] = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      if (init?.method && init.method !== "GET") {
        writes.push(init.method);
      }
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 1 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "newer-sha" } });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(
      repository.commitDatabase(
        createDatabaseSnapshot("UTC"),
        context,
        "stale-sha",
        {},
        "weekly update",
      ),
    ).rejects.toBeInstanceOf(GitHubConflictError);
    expect(writes).toEqual([]);
  });

  it("initializes only a completely empty repository by creating main", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 0 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.includes("/commits?per_page=1")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob-sha" });
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree-sha" });
      }
      if (url.endsWith("/git/commits")) {
        return jsonResponse({ sha: "initial-commit", tree: { sha: "tree-sha" } });
      }
      if (url.endsWith("/git/refs")) {
        return jsonResponse({ ref: "refs/heads/main" }, 201);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(
      repository.createDatabase(createDatabaseSnapshot("UTC"), context),
    ).resolves.toMatchObject({ commitSha: "initial-commit" });

    const createMainRef = requests.find(({ url, init }) =>
      url.endsWith("/git/refs") && init?.method === "POST",
    );
    expect(JSON.parse(String(createMainRef?.init?.body))).toEqual({
      ref: "refs/heads/main",
      sha: "initial-commit",
    });
    expect(
      requests.some(({ url, init }) => url.endsWith("/git/refs/heads/main") && init?.method === "PATCH"),
    ).toBe(false);
  });

  it("publishes updates with a non-forced main ref update", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 1 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "parent-sha" } });
      }
      if (url.endsWith("/git/commits/parent-sha")) {
        return jsonResponse({ tree: { sha: "parent-tree" } });
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob-sha" });
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree-sha" });
      }
      if (url.endsWith("/git/commits")) {
        return jsonResponse({ sha: "commit-sha", tree: { sha: "tree-sha" } });
      }
      if (url.endsWith("/git/refs/heads/main")) {
        return jsonResponse({ object: { sha: "commit-sha" } });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(
      repository.commitDatabase(
        createDatabaseSnapshot("UTC"),
        context,
        "parent-sha",
        {},
        "weekly update",
      ),
    ).resolves.toMatchObject({ commitSha: "commit-sha" });

    const refUpdate = requests.find(({ url, init }) =>
      url.endsWith("/git/refs/heads/main") && init?.method === "PATCH",
    );
    expect(JSON.parse(String(refUpdate?.init?.body))).toEqual({
      sha: "commit-sha",
      force: false,
    });
  });

  it("reports a non-fast-forward ref rejection as a synchronization conflict", async () => {
    const repository = new GitHubRepository(address, "token", async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 1 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "parent-sha" } });
      }
      if (url.endsWith("/git/commits/parent-sha")) {
        return jsonResponse({ tree: { sha: "parent-tree" } });
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob-sha" });
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree-sha" });
      }
      if (url.endsWith("/git/commits")) {
        return jsonResponse({ sha: "commit-sha", tree: { sha: "tree-sha" } });
      }
      if (url.endsWith("/git/refs/heads/main")) {
        return jsonResponse({ message: "Update is not a fast forward" }, 422);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(
      repository.commitDatabase(
        createDatabaseSnapshot("UTC"),
        context,
        "parent-sha",
        {},
        "weekly update",
      ),
    ).rejects.toMatchObject({
      name: "GitHubConflictError",
      message: expect.stringContaining("not a fast forward"),
    });
  });

  it("does not misclassify unrelated GitHub validation errors as branch races", async () => {
    const repository = new GitHubRepository(address, "token", async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 1 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "parent-sha" } });
      }
      if (url.endsWith("/git/commits/parent-sha")) {
        return jsonResponse({ tree: { sha: "parent-tree" } });
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob-sha" });
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree-sha" });
      }
      if (url.endsWith("/git/commits")) {
        return jsonResponse({ sha: "commit-sha", tree: { sha: "tree-sha" } });
      }
      if (url.endsWith("/git/refs/heads/main")) {
        return jsonResponse({ message: "Protected branch update denied" }, 422);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(
      repository.commitDatabase(
        createDatabaseSnapshot("UTC"),
        context,
        "parent-sha",
        {},
        "weekly update",
      ),
    ).rejects.toBeInstanceOf(GitHubApiError);
  });
});

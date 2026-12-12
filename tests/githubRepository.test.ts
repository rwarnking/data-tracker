import { describe, expect, it, vi } from "vitest";
import { createDatabaseSnapshot } from "../src/services/database";
import { decryptDatabaseIndex, encryptDatabase } from "../src/services/encryptedDatabase";
import { createEncryptionContext } from "../src/services/encryption";
import { createTimestampEvent } from "../src/services/events";
import { createTracker } from "../src/services/trackers";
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
  it("calls the default fetch with the global receiver required by browsers", async () => {
    const fetcher = vi.fn(function (this: typeof globalThis) {
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return Promise.resolve(jsonResponse({ message: "Bad credentials" }, 401));
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const repository = new GitHubRepository(address, "token");
      await expect(repository.readDatabase("passphrase")).rejects.toMatchObject({
        name: "GitHubApiError",
        status: 401,
      });
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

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

  it("reads tracker files over 1 MB through the Git blobs API", async () => {
    const context = await createEncryptionContext("passphrase for repository tests");
    const tracker = createTracker({ type: "timestamp", label: "Large" });
    const event = createTimestampEvent(tracker.id, "2026-12-01T08:00:00.000Z");
    const bundle = await encryptDatabase(
      createDatabaseSnapshot("UTC", [tracker], [event]),
      context,
    );
    const [fileName, fileContent] = Object.entries(bundle.trackerFiles)[0];
    const base64 = (value: string) => Buffer.from(value, "utf-8").toString("base64");
    const repository = new GitHubRepository(address, "token", async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 2 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ object: { sha: "main-sha" } });
      }
      if (url.includes("/contents/database.enc?")) {
        return jsonResponse({ type: "file", encoding: "base64", content: base64(bundle.metadata) });
      }
      if (url.includes(`/contents/${fileName}?`)) {
        return jsonResponse({ type: "file", encoding: "none", content: "", sha: "blob-sha" });
      }
      if (url.endsWith("/git/blobs/blob-sha")) {
        return jsonResponse({ encoding: "base64", content: base64(fileContent) });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });

    const remote = await repository.readDatabaseWithContext(context);

    expect(remote?.snapshot.events).toEqual([event]);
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

  it("initializes an empty repository with an encrypted contents API commit", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 0 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.includes("/commits?per_page=1")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/contents/database.enc") && init?.method === "PUT") {
        return jsonResponse({ commit: { sha: "initial-commit" } }, 201);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(repository.readDatabase("passphrase")).resolves.toBeNull();
    await expect(
      repository.createDatabase(createDatabaseSnapshot("UTC"), context),
    ).resolves.toEqual({ commitSha: "initial-commit", trackerFileIds: {} });

    const creation = requests.find(({ url, init }) =>
      url.endsWith("/contents/database.enc") && init?.method === "PUT",
    );
    const body = JSON.parse(String(creation?.init?.body));
    expect(body).toMatchObject({ branch: "main", message: "Initialize Daymark database" });
    await expect(decryptDatabaseIndex(atob(body.content), context)).resolves.toMatchObject({
      timezone: "UTC",
      trackers: [],
    });
    expect(requests.filter(({ init }) => init?.method === "PUT")).toHaveLength(1);
  });

  it("publishes local trackers after an encrypted empty bootstrap", async () => {
    let head: string | null = null;
    let initialContent = "";
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: head ? 1 : 0 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return head
          ? jsonResponse({ object: { sha: head } })
          : jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.includes("/commits?per_page=1")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/contents/database.enc") && init?.method === "PUT") {
        initialContent = atob(JSON.parse(String(init.body)).content);
        head = "initial-commit";
        return jsonResponse({ commit: { sha: head } }, 201);
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob-sha" });
      }
      if (url.endsWith("/git/commits/initial-commit")) {
        return jsonResponse({ tree: { sha: "initial-tree" } });
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree-sha" });
      }
      if (url.endsWith("/git/commits")) {
        return jsonResponse({ sha: "final-commit", tree: { sha: "tree-sha" } });
      }
      if (url.endsWith("/git/refs/heads/main") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ sha: "final-commit", force: false });
        return jsonResponse({ object: { sha: "final-commit" } });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");
    const tracker = createTracker(
      { type: "timestamp", label: "Example" },
      "2026-12-01T00:00:00Z",
    );

    const result = await repository.createDatabase(
      createDatabaseSnapshot("UTC", [tracker]),
      context,
    );

    expect(result.commitSha).toBe("final-commit");
    expect(result.trackerFileIds[tracker.id]).toBeDefined();
    await expect(decryptDatabaseIndex(initialContent, context)).resolves.toMatchObject({
      trackers: [],
    });
  });

  it("does not treat unrelated GitHub conflicts as empty repositories", async () => {
    const repository = new GitHubRepository(address, "token", async (input) => {
      if (String(input).endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 0 });
      }
      return jsonResponse({ message: "Repository unavailable" }, 409);
    });

    await expect(repository.readDatabase("passphrase")).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 409,
      detail: "Repository unavailable",
    });
  });

  it("does not write to a non-empty repository without main", async () => {
    const writes: string[] = [];
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      if (init?.method && init.method !== "GET") {
        writes.push(init.method);
      }
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: 2 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.includes("/commits?per_page=1")) {
        return jsonResponse([{ sha: "existing" }]);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");

    await expect(repository.createDatabase(createDatabaseSnapshot("UTC"), context))
      .rejects.toThrow(/not empty/i);
    expect(writes).toEqual([]);
  });

  it("reports a failed tracker commit after bootstrap without claiming success", async () => {
    let initialized = false;
    const repository = new GitHubRepository(address, "token", async (input, init) => {
      const url = String(input);
      if (url.endsWith("/repos/owner/private")) {
        return jsonResponse({ default_branch: "main", size: initialized ? 1 : 0 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return initialized
          ? jsonResponse({ object: { sha: "initial-commit" } })
          : jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.includes("/commits?per_page=1")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/contents/database.enc") && init?.method === "PUT") {
        initialized = true;
        return jsonResponse({ commit: { sha: "initial-commit" } }, 201);
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ message: "Write denied" }, 403);
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    });
    const context = await createEncryptionContext("passphrase for repository tests");
    const tracker = createTracker(
      { type: "timestamp", label: "Example" },
      "2026-12-01T00:00:00Z",
    );

    await expect(repository.createDatabase(createDatabaseSnapshot("UTC", [tracker]), context))
      .rejects.toThrow(/empty database was created.*local changes were kept/i);
    expect(initialized).toBe(true);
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

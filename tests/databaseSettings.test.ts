// @vitest-environment jsdom

import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.vue";
import { encodeDatabaseQr } from "../src/services/databaseQr";
import { LocalStorageEncryptionKeyStorage } from "../src/services/encryptionKeyStorage";
import { LocalStorageGitHubConfigurationStorage } from "../src/services/githubConfigurationStorage";
import { parseGitHubRepositoryUrl } from "../src/services/githubRepository";
import type { GitHubDatabaseConfiguration } from "../src/types/github";
import { formatInTimeZone } from "../src/utils/dates";

const mocks = vi.hoisted(() => ({
  scanned: "",
  readDatabase: vi.fn(),
  createQr: vi.fn(),
}));

vi.mock("../src/services/localDatabaseStorage", () => ({
  IndexedDbLocalDatabaseStorage: class {
    state: unknown;
    async load() {
      return this.state;
    }
    async update(mutate: (state: unknown) => { state: unknown; result: unknown }) {
      const updated = mutate(this.state);
      this.state = updated.state;
      return updated;
    }
  },
}));

vi.mock("../src/services/githubRepository", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/githubRepository")>();
  return {
    ...original,
    GitHubRepository: class {
      readDatabase = mocks.readDatabase;
    },
  };
});

vi.mock("qrcode", () => ({ default: { toDataURL: mocks.createQr } }));

vi.mock("../src/components/DatabaseQrScanner.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      emits: ["scanned", "cancel"],
      setup(_, { emit }) {
        return () => h("button", {
          class: "mock-scan",
          onClick: () => emit("scanned", mocks.scanned),
        }, "Finish scan");
      },
    }),
  };
});

const mountedApps: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];
const storage = new LocalStorageGitHubConfigurationStorage();
const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

function database(url: string, token: string): GitHubDatabaseConfiguration {
  const address = parseGitHubRepositoryUrl(url);
  return {
    ...address,
    name: address.repository,
    token,
    trackerFileIds: {},
    committedTrackerIds: [],
  };
}

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
    .find((element) => element.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function setInput(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openSettings() {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(App);
  app.mount(root);
  mountedApps.push({ app, root });
  await vi.waitFor(() => expect(root.querySelector(".loading-state")).toBeNull());
  root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click();
  await nextTick();
  return root;
}

beforeEach(() => {
  localStorage.clear();
  mocks.readDatabase.mockReset();
  mocks.createQr.mockReset();
  mocks.scanned = "";
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  for (const { app, root } of mountedApps.splice(0)) {
    app.unmount();
    root.remove();
  }
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

describe("GitHub database settings", () => {
  it("shows a temporary toast after saving a timezone", async () => {
    const root = await openSettings();
    vi.useFakeTimers();
    button(root, "Save settings").click();
    await vi.advanceTimersByTimeAsync(100);
    await nextTick();
    expect(root.querySelector(".toast")?.textContent).toContain("Settings saved locally.");
    expect(root.querySelector(".settings-panel")).toBeNull();
    await vi.advanceTimersByTimeAsync(4000);
    await nextTick();
    expect(root.querySelector(".toast")).toBeNull();
  });

  it("refreshes the saved-event toast when tracking again", async () => {
    const root = await openSettings();
    root.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')?.click();
    await nextTick();
    button(root, "Create your first tracker").click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="e.g. Exercise"]')!, "Water");
    button(root, "Create tracker").click();
    await vi.waitFor(() => expect(root.querySelector(".tracker-card")).not.toBeNull());

    vi.useFakeTimers();
    button(root, "Track now").click();
    await vi.advanceTimersByTimeAsync(100);
    expect(root.querySelector(".toast")?.textContent).toContain("Event saved locally and pending sync.");
    await vi.advanceTimersByTimeAsync(3000);
    button(root, "Track now").click();
    await vi.advanceTimersByTimeAsync(3100);
    expect(root.querySelector(".toast")?.textContent).toContain("Event saved locally and pending sync.");
    await vi.advanceTimersByTimeAsync(1000);
    expect(root.querySelector(".toast")).toBeNull();
  });

  it("shows a saved-event toast when stopping a timer", async () => {
    const root = await openSettings();
    root.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')?.click();
    await nextTick();
    button(root, "Create your first tracker").click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="e.g. Exercise"]')!, "Exercise");
    root.querySelector<HTMLInputElement>('input[value="timerange"]')?.click();
    await nextTick();
    button(root, "Create tracker").click();
    await vi.waitFor(() => expect(root.querySelector(".tracker-card")).not.toBeNull());
    button(root, "Start").click();
    await vi.waitFor(() => expect(root.querySelector(".tracker-card-running")).not.toBeNull());
    button(root, "Stop").click();
    await vi.waitFor(() => expect(root.querySelector(".toast")?.textContent)
      .toContain("Event saved locally and pending sync."));
  });

  it("saves the clock format and updates tracker and history timestamps", async () => {
    const root = await openSettings();
    root.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')?.click();
    await nextTick();
    button(root, "Create your first tracker").click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="e.g. Exercise"]')!, "Water");
    button(root, "Create tracker").click();
    await vi.waitFor(() => expect(root.querySelector(".tracker-card")).not.toBeNull());

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T13:15:00.000Z"));
    button(root, "Track now").click();
    await vi.advanceTimersByTimeAsync(100);
    root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Europe/Berlin"]')!, "UTC");
    const select = root.querySelector<HTMLSelectElement>(".settings-form select")!;
    expect(select.value).toBe("system");
    select.value = "24";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    button(root, "Save settings").click();
    await vi.advanceTimersByTimeAsync(100);
    const timestamp = "2026-03-01T13:15:00.000Z";
    expect(root.querySelector(".last-tracked")?.textContent)
      .toContain(formatInTimeZone(timestamp, "UTC", "short", "24"));
    button(root, "History").click();
    await nextTick();
    expect(root.querySelector(".history-table")?.textContent)
      .toContain(formatInTimeZone(timestamp, "UTC", "short", "24"));

    root.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click();
    await nextTick();
    const savedSelect = root.querySelector<HTMLSelectElement>(".settings-form select")!;
    expect(savedSelect.value).toBe("24");
    savedSelect.value = "12";
    savedSelect.dispatchEvent(new Event("change", { bubbles: true }));
    button(root, "Save settings").click();
    await vi.advanceTimersByTimeAsync(100);
    expect(root.querySelector(".history-table")?.textContent)
      .toContain(formatInTimeZone(timestamp, "UTC", "short", "12"));
  });

  it("lists databases and edits one without changing another or allowing URL edits", async () => {
    const first = database("first/repo", "old-token");
    const second = database("second/repo", "other-token");
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [first, second] });
    mocks.readDatabase.mockResolvedValue({
      context: { salt: "test-salt", key: {} },
      commitSha: "remote-sha",
      trackerFileIds: {},
      snapshot: { version: 1, timezone: "UTC", trackers: [], events: [] },
    });
    const root = await openSettings();
    expect(root.querySelectorAll(".database-list-item")).toHaveLength(2);
    root.querySelectorAll<HTMLButtonElement>(".database-list-item")[0].click();
    await nextTick();
    const url = root.querySelector<HTMLInputElement>('input[autocomplete="url"]')!;
    const token = root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')!;
    expect(url.readOnly).toBe(true);
    expect(url.value).toBe(first.url);
    expect(token.value).toBe("old-token");
    setInput(token, "new-token");
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Enter a passphrase"]')!, "passphrase");
    button(root, "Save and connect").click();
    await vi.waitFor(() => expect(root.querySelector(".settings-panel")).toBeNull());
    const saved = storage.load();
    expect(saved.activeDatabaseId).toBe(first.id);
    expect(saved.databases.find((item) => item.id === first.id)?.token).toBe("new-token");
    expect(saved.databases.find((item) => item.id === second.id)).toEqual(second);
  });

  it("scans into a new form without connecting or remembering credentials", async () => {
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [] });
    const root = await openSettings();
    button(root, "Add GitHub database").click();
    await nextTick();
    mocks.scanned = encodeDatabaseQr({ url: "owner/repo", token: "secret-token", passphrase: "secret-key" });
    button(root, "Scan database QR").click();
    await nextTick();
    root.querySelector<HTMLButtonElement>(".mock-scan")?.click();
    await nextTick();
    expect(root.querySelector<HTMLInputElement>('input[autocomplete="url"]')?.value).toBe("https://github.com/owner/repo");
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')?.value).toBe("secret-token");
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Enter a passphrase"]')?.value).toBe("secret-key");
    expect(storage.load().databases).toEqual([]);
    expect(mocks.readDatabase).not.toHaveBeenCalled();
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('.github-settings input[type="checkbox"], .encryption-settings input[type="checkbox"]')).every((input) => !input.checked)).toBe(true);
  });

  it("rejects a QR code for a different repository when editing", async () => {
    const saved = database("first/repo", "old-token");
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [saved] });
    const root = await openSettings();
    root.querySelector<HTMLButtonElement>(".database-list-item")?.click();
    await nextTick();
    mocks.scanned = encodeDatabaseQr({ url: "second/repo", token: "other-token", passphrase: "other-key" });
    button(root, "Scan database QR").click();
    await nextTick();
    root.querySelector<HTMLButtonElement>(".mock-scan")?.click();
    await nextTick();
    expect(root.querySelector(".github-settings [role=alert]")?.textContent).toContain("different repository");
    expect(root.querySelector<HTMLInputElement>('input[autocomplete="url"]')?.value).toBe(saved.url);
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')?.value).toBe("old-token");
    mocks.scanned = encodeDatabaseQr({ url: "FIRST/REPO", token: "updated-token", passphrase: "updated-key" });
    button(root, "Scan database QR").click();
    await nextTick();
    root.querySelector<HTMLButtonElement>(".mock-scan")?.click();
    await nextTick();
    expect(root.querySelector<HTMLInputElement>('input[autocomplete="url"]')?.value).toBe(saved.url);
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')?.value).toBe("updated-token");
    button(root, "Add GitHub database").click();
    await nextTick();
    const newUrl = root.querySelector<HTMLInputElement>('input[autocomplete="url"]')!;
    expect(newUrl.readOnly).toBe(false);
    expect(newUrl.value).toBe("");
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')?.value).toBe("");
  });

  it("only generates a complete credential QR after confirmation", async () => {
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mocks.createQr.mockResolvedValue("data:image/png;base64,example");
    const root = await openSettings();
    button(root, "Add GitHub database").click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[autocomplete="url"]')!, "owner/repo");
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')!, "secret-token");
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Enter a passphrase"]')!, "secret-key");
    button(root, "Show database QR").click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(mocks.createQr).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    button(root, "Show database QR").click();
    await vi.waitFor(() => expect(root.querySelector(".qr-image")).not.toBeNull());
    expect(JSON.parse(mocks.createQr.mock.calls[0][0])).toMatchObject({
      url: "https://github.com/owner/repo",
      token: "secret-token",
      passphrase: "secret-key",
    });
    expect(root.querySelector(".qr-warning")?.textContent).toContain("encryption passphrase");
    expect(storage.load().databases).toEqual([]);
  });

  it("uses the selected database's saved key for its QR without exposing it in the form", async () => {
    const first = database("first/repo", "first-token");
    const second = database("second/repo", "second-token");
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [first, second] });
    const keys = new LocalStorageEncryptionKeyStorage();
    keys.save(first.id, { passphrase: "first-key", salt: "first-salt" });
    keys.save(second.id, { passphrase: "second-key", salt: "second-salt" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.createQr.mockResolvedValue("data:image/png;base64,example");
    const root = await openSettings();
    root.querySelectorAll<HTMLButtonElement>(".database-list-item")[1].click();
    await nextTick();
    expect(root.querySelector<HTMLInputElement>('input[placeholder="Enter a passphrase"]')?.value).toBe("");
    button(root, "Show database QR").click();
    await vi.waitFor(() => expect(root.querySelector(".qr-image")).not.toBeNull());
    expect(JSON.parse(mocks.createQr.mock.calls[0][0])).toMatchObject({
      url: second.url,
      token: "second-token",
      passphrase: "second-key",
    });
    expect(storage.load().activeDatabaseId).toBe("local-database");
  });

  it("does not display a QR code after the database editor is closed", async () => {
    storage.save({ version: 1, activeDatabaseId: "local-database", databases: [] });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let finishQr: (value: string) => void = () => {
      throw new Error("QR generation was not started.");
    };
    mocks.createQr.mockReturnValue(new Promise<string>((resolve) => { finishQr = resolve; }));
    const root = await openSettings();
    button(root, "Add GitHub database").click();
    await nextTick();
    setInput(root.querySelector<HTMLInputElement>('input[autocomplete="url"]')!, "owner/repo");
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Token with access to this repository"]')!, "token");
    setInput(root.querySelector<HTMLInputElement>('input[placeholder="Enter a passphrase"]')!, "key");
    button(root, "Show database QR").click();
    button(root, "Close editor").click();
    finishQr("data:image/png;base64,example");
    await nextTick();
    expect(root.querySelector(".qr-image")).toBeNull();
  });
});

// @vitest-environment jsdom

import { createApp, nextTick } from "vue";
import { afterEach, describe, expect, it } from "vitest";
import ImportDialog from "../src/components/ImportDialog.vue";
import type { Event as TrackerEvent } from "../src/types/event";
import type { Tracker } from "../src/types/tracker";

const tracker: Tracker = {
  id: "tracker-1",
  label: "Medication",
  type: "timestamp",
  createdAt: "2026-12-01T00:00:00.000Z",
};

const mountedApps: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];

function mountImportDialog(
  trackers: readonly Tracker[],
  onApply: (trackers: Tracker[], events: TrackerEvent[]) => void,
): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(ImportDialog, {
    open: true,
    trackers,
    events: [],
    saveError: "",
    saving: false,
    onApply,
  });
  app.mount(root);
  mountedApps.push({ app, root });
  return root;
}

afterEach(() => {
  for (const { app, root } of mountedApps.splice(0)) {
    app.unmount();
    root.remove();
  }
});

describe("import dialog", () => {
  it("previews plain-text rows and applies them to a selected tracker", async () => {
    let imported: { trackers: Tracker[]; events: TrackerEvent[] } | undefined;
    const root = mountImportDialog([tracker], (trackers, events) => {
      imported = { trackers, events };
    });

    const format = root.querySelector<HTMLSelectElement>('select[aria-label="Import format"]')!;
    format.value = "text";
    format.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Import content"]')!;
    input.value = "Medication 2026-12-01T08:00:00Z";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    root.querySelector<HTMLButtonElement>(".import-panel button.button-quiet")?.click();
    await nextTick();

    const mapping = root.querySelector<HTMLSelectElement>(
      'select[aria-label="Map plain-text label Medication"]',
    )!;
    mapping.value = tracker.id;
    mapping.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();

    const apply = Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Import as pending"));
    expect(apply?.disabled).toBe(false);
    apply?.click();

    expect(imported?.trackers).toEqual([]);
    expect(imported?.events).toHaveLength(1);
    expect(imported?.events[0]).toMatchObject({
      trackerId: tracker.id,
      type: "timestamp",
      timestamp: "2026-12-01T08:00:00.000Z",
    });
  });

  it("does not offer an occupied conflicting tracker ID as an import option", async () => {
    const incoming = { ...tracker, label: "Different medication" };
    const document = {
      format: "daymark-export",
      formatVersion: 1,
      exportedAt: "2026-12-02T00:00:00.000Z",
      timezone: "UTC",
      remoteStatus: "not-configured",
      complete: true,
      trackers: [{ ...incoming, events: [] }],
    };
    const root = mountImportDialog([tracker], () => {});
    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Import content"]')!;
    input.value = JSON.stringify(document);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    root.querySelector<HTMLButtonElement>(".import-panel button.button-quiet")?.click();
    await nextTick();

    const mapping = root.querySelector<HTMLSelectElement>(
      'select[aria-label="Map imported tracker Different medication"]',
    )!;
    expect(Array.from(mapping.options).some((option) => option.value === "__import__"))
      .toBe(false);
  });
});

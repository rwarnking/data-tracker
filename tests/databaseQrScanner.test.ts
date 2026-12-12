// @vitest-environment jsdom

import { createApp, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import DatabaseQrScanner from "../src/components/DatabaseQrScanner.vue";

const decoder = vi.hoisted(() => vi.fn());
vi.mock("jsqr", () => ({ default: decoder }));

const mountedApps: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];
const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
const originalGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");

function mountScanner(onScanned?: (value: string) => void) {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(DatabaseQrScanner, { onScanned });
  app.mount(root);
  mountedApps.push({ app, root });
  return { app, root };
}

afterEach(() => {
  for (const { app, root } of mountedApps.splice(0)) {
    app.unmount();
    root.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalMediaDevices) {
    Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  if (originalGetContext) {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", originalGetContext);
  }
});

describe("database QR scanner", () => {
  it("stops a camera granted after the scanner was closed", async () => {
    const stop = vi.fn();
    let grantCamera: (value: { getTracks: () => Array<{ stop: () => void }> }) => void = () => {
      throw new Error("Camera permission was not requested.");
    };
    const camera = new Promise<{ getTracks: () => Array<{ stop: () => void }> }>((resolve) => {
      grantCamera = resolve;
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(() => camera) },
    });
    const { app } = mountScanner();
    app.unmount();
    mountedApps.pop()?.root.remove();
    grantCamera({ getTracks: () => [{ stop }] });
    await camera;
    await nextTick();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("shows camera permission errors", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(new Error("Camera permission denied.")) },
    });
    const { root } = mountScanner();
    await vi.waitFor(() => {
      expect(root.querySelector('[role="alert"]')?.textContent).toContain("Camera permission denied.");
    });
  });

  it("emits a decoded QR value and stops the camera", async () => {
    const stop = vi.fn();
    const scanned = vi.fn();
    let scanFrame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      scanFrame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(2);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(2);
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray(16), width: 2, height: 2 }),
      }),
    });
    decoder.mockReturnValue({ data: "test-qr" });
    mountScanner(scanned);
    await vi.waitFor(() => expect(scanFrame).toBeDefined());
    scanFrame?.(0);
    expect(scanned).toHaveBeenCalledWith("test-qr");
    expect(stop).toHaveBeenCalledOnce();
  });
});

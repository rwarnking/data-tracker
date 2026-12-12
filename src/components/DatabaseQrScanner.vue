<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import jsQR from "jsqr";

const emit = defineEmits<{
  scanned: [value: string];
  cancel: [];
}>();

const video = ref<HTMLVideoElement | null>(null);
const error = ref("");
let stream: MediaStream | undefined;
let frame: number | undefined;
let closed = false;

function stopCamera(): void {
  if (frame !== undefined) {
    cancelAnimationFrame(frame);
    frame = undefined;
  }
  stream?.getTracks().forEach((track) => track.stop());
  stream = undefined;
}

onMounted(async () => {
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Camera access requires HTTPS or localhost and a supported browser.",
      );
    }
    const camera = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
    if (closed) {
      camera.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = camera;
    const element = video.value;
    if (!element) {
      throw new Error("Camera preview is unavailable.");
    }
    element.srcObject = camera;
    await element.play();
    if (closed) {
      return;
    }
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      throw new Error("QR scanning is not supported by this browser.");
    }
    const scan = () => {
      if (closed) {
        return;
      }
      try {
        if (element.videoWidth && element.videoHeight) {
          canvas.width = element.videoWidth;
          canvas.height = element.videoHeight;
          context.drawImage(element, 0, 0, canvas.width, canvas.height);
          const image = context.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(image.data, image.width, image.height);
          if (code) {
            stopCamera();
            emit("scanned", code.data);
            return;
          }
        }
        frame = requestAnimationFrame(scan);
      } catch (scanError) {
        stopCamera();
        error.value =
          scanError instanceof Error
            ? scanError.message
            : "Could not scan the QR code.";
      }
    };
    frame = requestAnimationFrame(scan);
  } catch (cameraError) {
    stopCamera();
    error.value =
      cameraError instanceof Error
        ? cameraError.message
        : "Could not access the camera.";
  }
});

onUnmounted(() => {
  closed = true;
  stopCamera();
});
</script>

<template>
  <div class="modal-backdrop qr-backdrop" @click.self="emit('cancel')">
    <section
      class="modal-panel qr-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-qr-title"
    >
      <header class="modal-header">
        <h2 id="scan-qr-title">Scan database QR code</h2>
        <button
          class="icon-button"
          type="button"
          aria-label="Close scanner"
          @click="emit('cancel')"
        >
          ×
        </button>
      </header>
      <p class="helper-text">
        Point your camera at a Daymark database QR code.
      </p>
      <video ref="video" class="qr-video" autoplay muted playsinline></video>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <footer class="modal-actions">
        <button
          class="button button-quiet"
          type="button"
          @click="emit('cancel')"
        >
          Cancel
        </button>
      </footer>
    </section>
  </div>
</template>

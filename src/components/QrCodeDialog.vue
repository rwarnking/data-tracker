<script setup lang="ts">
defineProps<{ image: string }>();

const emit = defineEmits<{ close: [] }>();
</script>

<template>
  <div class="modal-backdrop qr-backdrop" @click.self="emit('close')">
    <section
      class="modal-panel qr-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-title"
    >
      <header class="modal-header">
        <div>
          <p class="eyebrow">Device transfer</p>
          <h2 id="qr-title">Database connection</h2>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="Close QR code"
          @click="emit('close')"
        >
          ×
        </button>
      </header>
      <img
        class="qr-image"
        :src="image"
        alt="QR code containing the repository URL, GitHub token, and encryption passphrase"
      />
      <p class="qr-warning" role="alert">
        Anyone who scans or photographs this code can use your GitHub token and
        encryption passphrase to access your database. The code is not uploaded
        or saved by Daymark.
      </p>
      <footer class="modal-actions">
        <button
          class="button button-quiet"
          type="button"
          @click="emit('close')"
        >
          Close
        </button>
      </footer>
    </section>
  </div>
</template>

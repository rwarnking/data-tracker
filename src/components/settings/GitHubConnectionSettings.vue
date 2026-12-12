<script setup lang="ts">
defineProps<{
  busy: boolean;
  editing: boolean;
  qrError: string;
}>();

const emit = defineEmits<{
  close: [];
  scan: [];
  showQr: [];
}>();

const url = defineModel<string>("url", { required: true });
const token = defineModel<string>("token", { required: true });
const rememberToken = defineModel<boolean>("rememberToken", {
  required: true,
});
</script>

<template>
  <section class="github-settings" aria-labelledby="github-settings-title">
    <div class="encryption-heading">
      <div>
        <p class="eyebrow">Encrypted remote storage</p>
        <h3 id="github-settings-title">
          {{ editing ? "Edit GitHub database" : "Add GitHub database" }}
        </h3>
      </div>
      <button
        class="text-button"
        type="button"
        :disabled="busy"
        @click="emit('close')"
      >
        Close editor
      </button>
    </div>
    <label>
      GitHub repository URL
      <input
        v-model="url"
        :disabled="busy"
        :readonly="editing"
        autocomplete="url"
        placeholder="https://github.com/owner/repository"
      />
    </label>
    <label>
      Fine-grained personal access token
      <input
        v-model="token"
        :disabled="busy"
        type="password"
        autocomplete="off"
        placeholder="Token with access to this repository"
      />
    </label>
    <label class="remember-key">
      <input v-model="rememberToken" type="checkbox" :disabled="busy" />
      <span>Remember this GitHub token on this device</span>
    </label>
    <p class="helper-text">
      Use a fine-grained token with Contents read/write access to this
      repository. Remembered credentials are readable by anyone with access to
      this browser profile; neither is uploaded to GitHub.
    </p>
    <p class="helper-text">
      {{
        editing
          ? "Repository URLs cannot be changed. Add another database to use a different repository."
          : "Connect a repository to add it to the database choices above. Adding one does not replace Local only."
      }}
    </p>
    <div class="qr-actions">
      <button
        class="button button-quiet"
        type="button"
        :disabled="busy"
        @click="emit('scan')"
      >
        Scan database QR
      </button>
      <button
        class="button button-quiet"
        type="button"
        :disabled="busy"
        @click="emit('showQr')"
      >
        Show database QR
      </button>
    </div>
    <p v-if="qrError" class="form-error" role="alert">{{ qrError }}</p>
  </section>
</template>

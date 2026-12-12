<script setup lang="ts">
defineProps<{
  busy: boolean;
  editing: boolean;
  editingActive: boolean;
  keyReady: boolean;
  storedKeyAvailable: boolean;
  generatedPassphrase: string;
  notice: string;
  error: string;
  connectionError: string;
}>();

const emit = defineEmits<{
  generate: [];
  copy: [];
  useKey: [];
  connect: [];
  unlockSaved: [];
  deleteKey: [];
}>();

const passphrase = defineModel<string>("passphrase", { required: true });
const showPassphrase = defineModel<boolean>("showPassphrase", {
  required: true,
});
const rememberKey = defineModel<boolean>("rememberKey", { required: true });
</script>

<template>
  <section
    class="encryption-settings"
    aria-labelledby="encryption-settings-title"
  >
    <div class="encryption-heading">
      <div>
        <p class="eyebrow">At-rest repository protection</p>
        <h3 id="encryption-settings-title">Encryption key</h3>
      </div>
      <span
        class="key-status"
        :class="{ 'key-active': editingActive && keyReady }"
      >
        {{
          editingActive && keyReady
            ? "Ready this session"
            : storedKeyAvailable
              ? "Saved on this device"
              : "Not configured"
        }}
      </span>
    </div>

    <p class="helper-text">
      A passphrase will protect encrypted GitHub files. More than 20 characters
      is recommended; the generated key uses 32 random characters. The current
      local working copy stays in browser storage, and deleting a saved key does
      not erase it or change GitHub.
    </p>

    <div class="key-entry">
      <label>
        Encryption passphrase
        <div class="password-control">
          <input
            v-model="passphrase"
            :disabled="busy"
            :type="showPassphrase ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="Enter a passphrase"
          />
          <button
            class="text-button"
            type="button"
            :disabled="busy"
            @click="showPassphrase = !showPassphrase"
          >
            {{ showPassphrase ? "Hide" : "Show" }}
          </button>
        </div>
      </label>
      <button
        class="button button-quiet"
        type="button"
        :disabled="busy"
        @click="emit('generate')"
      >
        Generate secure key
      </button>
    </div>

    <div v-if="generatedPassphrase" class="generated-key" role="status">
      <p>
        Save this passphrase somewhere safe. It cannot be recovered if lost.
      </p>
      <code>{{ generatedPassphrase }}</code>
      <button
        class="text-button"
        type="button"
        :disabled="busy"
        @click="emit('copy')"
      >
        Copy passphrase
      </button>
    </div>

    <label class="remember-key">
      <input
        v-model="rememberKey"
        type="checkbox"
        :disabled="busy || storedKeyAvailable"
      />
      <span>Remember this passphrase on this device for convenience</span>
    </label>
    <p class="helper-text">
      A locally remembered passphrase is readable by anyone with access to this
      browser profile. Use Delete locally stored key to remove a saved
      passphrase.
    </p>

    <p v-if="notice" class="save-notice" role="status">{{ notice }}</p>
    <div class="key-actions">
      <button
        v-if="editingActive && storedKeyAvailable"
        class="button button-primary"
        type="button"
        :disabled="busy"
        @click="emit('useKey')"
      >
        Use key for this session
      </button>
      <button
        class="button button-primary"
        type="button"
        :disabled="busy"
        @click="emit('connect')"
      >
        {{
          busy
            ? "Connecting…"
            : editing
              ? "Save and connect"
              : "Connect or initialize"
        }}
      </button>
      <button
        v-if="storedKeyAvailable && editingActive"
        class="button button-quiet"
        type="button"
        :disabled="busy"
        @click="emit('unlockSaved')"
      >
        Use saved key
      </button>
    </div>
    <p v-if="connectionError" class="form-error" role="alert">
      {{ connectionError }}
    </p>

    <div v-if="storedKeyAvailable" class="delete-key-warning">
      <p>
        Deleting the locally stored encryption key may make the database
        inaccessible unless the key is available elsewhere.
      </p>
      <button
        class="text-button text-danger"
        type="button"
        :disabled="busy"
        @click="emit('deleteKey')"
      >
        Delete locally stored key
      </button>
    </div>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
  </section>
</template>

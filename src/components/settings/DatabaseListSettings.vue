<script setup lang="ts">
import type { GitHubDatabaseConfiguration } from "../../types/github";

defineProps<{
  databases: readonly GitHubDatabaseConfiguration[];
  activeDatabaseId: string;
  activeDatabase: GitHubDatabaseConfiguration | undefined;
  busy: boolean;
  hasPendingChanges: boolean;
  selectionError: string;
}>();

const emit = defineEmits<{
  select: [databaseId: string];
  edit: [database: GitHubDatabaseConfiguration];
  add: [];
  commit: [];
}>();

function selectFromEvent(event: globalThis.Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) {
    emit("select", target.value);
  }
}
</script>

<template>
  <section class="database-settings" aria-labelledby="database-settings-title">
    <div class="encryption-heading">
      <div>
        <p class="eyebrow">Data sources</p>
        <h3 id="database-settings-title">Databases</h3>
      </div>
      <span class="key-status">
        {{ activeDatabase ? "GitHub database" : "Local only" }}
      </span>
    </div>
    <label class="database-switcher">
      <span>Database to use</span>
      <select
        :value="activeDatabaseId"
        aria-label="Select database"
        :disabled="busy"
        @change="selectFromEvent"
      >
        <option value="local-database">Local only</option>
        <option
          v-for="database in databases"
          :key="database.id"
          :value="database.id"
        >
          {{ database.name }} ({{ database.owner }}/{{ database.repository }})
        </option>
      </select>
    </label>
    <p class="helper-text">
      Choose which database to use. Each GitHub repository is separate from
      Local only and keeps its own trackers and events.
    </p>
    <p v-if="selectionError" class="form-error" role="alert">
      {{ selectionError }}
    </p>
    <div class="database-list" aria-label="Saved GitHub databases">
      <p v-if="!databases.length" class="helper-text">
        No GitHub databases saved yet.
      </p>
      <button
        v-for="database in databases"
        :key="database.id"
        class="database-list-item"
        type="button"
        :disabled="busy"
        :aria-label="`Edit ${database.name} (${database.owner}/${database.repository})`"
        @click="emit('edit', database)"
      >
        <span>
          <strong>{{ database.name }}</strong>
          <small>{{ database.owner }}/{{ database.repository }}</small>
        </span>
        <span class="muted">Edit</span>
      </button>
    </div>
    <button
      class="button button-quiet"
      type="button"
      :disabled="busy"
      @click="emit('add')"
    >
      Add GitHub database
    </button>
    <button
      v-if="activeDatabase"
      class="button button-quiet"
      type="button"
      :disabled="busy || !hasPendingChanges"
      @click="emit('commit')"
    >
      {{ busy ? "Working…" : "Commit now" }}
    </button>
  </section>
</template>

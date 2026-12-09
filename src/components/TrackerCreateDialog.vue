<script setup lang="ts">
import { ref, watch } from "vue";
import type {
  NewTracker,
  NumericAggregation,
  TrackerType,
} from "../types/tracker";

const props = withDefaults(
  defineProps<{ open: boolean; saveError?: string; disabled?: boolean }>(),
  { disabled: false },
);
const emit = defineEmits<{
  cancel: [];
  save: [definition: NewTracker];
}>();

const label = ref("");
const type = ref<TrackerType>("timestamp");
const aggregation = ref<NumericAggregation>("sum");
const unit = ref("");
const error = ref("");

watch(
  () => props.open,
  (open) => {
    if (open) {
      label.value = "";
      type.value = "timestamp";
      aggregation.value = "sum";
      unit.value = "";
      error.value = "";
    }
  },
);

function submit(): void {
  error.value = "";
  const cleanLabel = label.value.trim();
  if (!cleanLabel) {
    error.value = "Enter a tracker name.";
    return;
  }

  const definition: NewTracker =
    type.value === "numeric"
      ? {
          type: "numeric",
          label: cleanLabel,
          aggregation: aggregation.value,
          ...(unit.value.trim() ? { unit: unit.value.trim() } : {}),
        }
      : { type: type.value, label: cleanLabel };

  emit("save", definition);
}
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('cancel')">
    <section
      class="modal-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-tracker-title"
    >
      <header class="modal-header">
        <div>
          <p class="eyebrow">New tracker</p>
          <h2 id="create-tracker-title">What would you like to track?</h2>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="Close"
          @click="emit('cancel')"
        >
          ×
        </button>
      </header>

      <form class="form-stack" @submit.prevent="submit">
        <label>
          Tracker name
          <input
            v-model="label"
            autofocus
            maxlength="80"
            placeholder="e.g. Exercise"
            required
          />
        </label>

        <fieldset class="type-picker">
          <legend>Type</legend>
          <label class="choice-card">
            <input v-model="type" type="radio" value="timestamp" />
            <span
              ><strong>Timestamp</strong
              ><small>Record an occurrence</small></span
            >
          </label>
          <label class="choice-card">
            <input v-model="type" type="radio" value="timerange" />
            <span
              ><strong>Timerange</strong><small>Track active time</small></span
            >
          </label>
          <label class="choice-card">
            <input v-model="type" type="radio" value="numeric" />
            <span><strong>Numeric</strong><small>Record a number</small></span>
          </label>
        </fieldset>

        <template v-if="type === 'numeric'">
          <label>
            Aggregation
            <select v-model="aggregation">
              <option value="sum">Sum</option>
              <option value="average">Average</option>
              <option value="minimum">Minimum</option>
              <option value="maximum">Maximum</option>
              <option value="count">Count</option>
              <option value="latest">Latest</option>
            </select>
          </label>
          <label>
            Unit <span class="optional">Optional</span>
            <input
              v-model="unit"
              maxlength="24"
              placeholder="e.g. kg, ml, °C"
            />
          </label>
        </template>

        <p v-if="error || saveError" class="form-error" role="alert">
          {{ error || saveError }}
        </p>
        <footer class="modal-actions">
          <button
            class="button button-quiet"
            type="button"
            @click="emit('cancel')"
          >
            Cancel
          </button>
          <button
            class="button button-primary"
            type="submit"
            :disabled="disabled"
          >
            Create tracker
          </button>
        </footer>
      </form>
    </section>
  </div>
</template>

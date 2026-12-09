import type { NewTracker, Tracker } from "../types/tracker";
import { assertUtcTimestamp, toUtcIsoString } from "../utils/dates";
import { createId } from "../utils/ids";
import { validateTracker } from "./validation";

export function createTracker(
  definition: NewTracker,
  createdAt: Date | string = new Date(),
): Tracker {
  const label = definition.label.trim();
  if (!label) {
    throw new TypeError("Tracker label cannot be empty.");
  }

  const tracker = {
    ...definition,
    label,
    id: createId(),
    createdAt: toUtcIsoString(createdAt),
  };
  assertUtcTimestamp(tracker.createdAt, "Tracker createdAt");
  validateTracker(tracker);
  return tracker;
}

export function sameTrackerMetadata(left: Tracker, right: Tracker): boolean {
  return (
    left.id === right.id &&
    left.label === right.label &&
    left.type === right.type &&
    left.createdAt === right.createdAt &&
    (left.type !== "numeric" ||
      (right.type === "numeric" &&
        left.aggregation === right.aggregation &&
        left.unit === right.unit))
  );
}

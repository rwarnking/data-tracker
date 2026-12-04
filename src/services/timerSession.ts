import type { TimerSegment, TimerangeEvent } from "../types/event";
import { assertUtcTimestamp, toUtcIsoString } from "../utils/dates";
import { createId } from "../utils/ids";
import { validateEvent } from "./validation";

export interface TimerSession {
  id: string;
  trackerId: string;
  revision: number;
  segments: TimerSegment[];
  activeSegmentStart?: string;
}

export function startTimerSession(
  trackerId: string,
  startedAt: Date | string = new Date(),
): TimerSession {
  const start = toUtcIsoString(startedAt);
  assertUtcTimestamp(start, "Timer start");
  return {
    id: createId(),
    trackerId,
    revision: 1,
    segments: [],
    activeSegmentStart: start,
  };
}

export function pauseTimerSession(
  session: TimerSession,
  pausedAt: Date | string = new Date(),
): TimerSession {
  if (!session.activeSegmentStart) {
    throw new Error("Cannot pause a timer session that is not running.");
  }
  return {
    ...session,
    segments: [
      ...session.segments,
      closeSegment(session.activeSegmentStart, toUtcIsoString(pausedAt)),
    ],
    activeSegmentStart: undefined,
  };
}

export function resumeTimerSession(
  session: TimerSession,
  resumedAt: Date | string = new Date(),
): TimerSession {
  if (session.activeSegmentStart) {
    throw new Error("Cannot resume a timer session that is already running.");
  }
  const start = toUtcIsoString(resumedAt);
  assertUtcTimestamp(start, "Timer resume");
  const previous = session.segments[session.segments.length - 1];
  if (previous && Date.parse(start) < Date.parse(previous.end)) {
    throw new RangeError("A resumed segment cannot start before the previous segment ends.");
  }
  return { ...session, activeSegmentStart: start };
}

export function stopTimerSession(
  session: TimerSession,
  stoppedAt: Date | string = new Date(),
): TimerangeEvent {
  const segments = session.activeSegmentStart
    ? [
        ...session.segments,
        closeSegment(session.activeSegmentStart, toUtcIsoString(stoppedAt)),
      ]
    : session.segments;

  const event: TimerangeEvent = {
    id: session.id,
    trackerId: session.trackerId,
    revision: session.revision,
    type: "timerange",
    segments,
  };
  validateEvent(event);
  return event;
}

function closeSegment(start: string, end: string): TimerSegment {
  assertUtcTimestamp(end, "Timer segment end");
  if (Date.parse(end) <= Date.parse(start)) {
    throw new RangeError("A timer segment must end after it starts.");
  }
  return { start, end };
}

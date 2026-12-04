export interface BaseEvent {
  id: string;
  trackerId: string;
  revision: number;
}

export interface TimestampEvent extends BaseEvent {
  type: "timestamp";
  timestamp: string;
}

export interface TimerSegment {
  start: string;
  end: string;
}

export interface TimerangeEvent extends BaseEvent {
  type: "timerange";
  segments: TimerSegment[];
}

export interface NumericEvent extends BaseEvent {
  type: "numeric";
  timestamp: string;
  value: number;
}

export type Event = TimestampEvent | TimerangeEvent | NumericEvent;

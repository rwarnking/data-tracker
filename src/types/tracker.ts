export type NumericAggregation =
  | "sum"
  | "average"
  | "minimum"
  | "maximum"
  | "count"
  | "latest";

export interface BaseTracker {
  id: string;
  label: string;
  createdAt: string;
}

export interface TrackerDefinitionMap {
  timestamp: BaseTracker & { type: "timestamp" };
  timerange: BaseTracker & { type: "timerange" };
  numeric: BaseTracker & {
    type: "numeric";
    aggregation: NumericAggregation;
    unit?: string;
  };
}

export type TrackerType = keyof TrackerDefinitionMap;
export type Tracker = TrackerDefinitionMap[TrackerType];

export type NewTracker =
  | { type: "timestamp"; label: string }
  | { type: "timerange"; label: string }
  | {
      type: "numeric";
      label: string;
      aggregation: NumericAggregation;
      unit?: string;
    };

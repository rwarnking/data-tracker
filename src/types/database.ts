import type { Event } from "./event";
import type { Tracker } from "./tracker";

export interface DatabaseSnapshot {
  version: 1;
  timezone: string;
  trackers: Tracker[];
  events: Event[];
}

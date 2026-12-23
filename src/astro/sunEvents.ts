// The next sunrise or sunset at a place.

import { sunAltitude } from "./solar";
import type { GeoLocation } from "./types";

/** The upper edge of the sun meets the horizon: 34′ of refraction plus a 16′ radius. */
const HORIZON_DEG = -0.833;
const STEP_MS = 10 * 60_000;
const SEARCH_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

/**
 * `at` is null when the sun does not cross the horizon in the next 24 hours (near the poles);
 * `kind` then says which crossing is not coming.
 */
export interface SunEvent {
  kind: "sunrise" | "sunset";
  at: Date | null;
}

/** The first crossing after `from`, to the minute. */
export function nextSunEvent(from: Date, loc: GeoLocation): SunEvent {
  const isUp = (ms: number): boolean => sunAltitude(new Date(ms), loc) > HORIZON_DEG;
  const start = from.getTime();
  const upNow = isUp(start);
  const kind = upNow ? "sunset" : "sunrise";

  for (let before = start; before < start + SEARCH_MS; before += STEP_MS) {
    let after = before + STEP_MS;
    if (isUp(after) === upNow) continue;
    let same = before;
    while (after - same > 1_000) {
      const middle = (same + after) / 2;
      if (isUp(middle) === upNow) same = middle;
      else after = middle;
    }
    return { kind, at: new Date(Math.round(after / MINUTE_MS) * MINUTE_MS) };
  }
  return { kind, at: null };
}

/** Whole minutes left until `at`, counted from the minute the clock shows. */
export function minutesUntil(from: Date, at: Date): number {
  const shown = Math.floor(from.getTime() / MINUTE_MS) * MINUTE_MS;
  return Math.max(0, Math.round((at.getTime() - shown) / MINUTE_MS));
}

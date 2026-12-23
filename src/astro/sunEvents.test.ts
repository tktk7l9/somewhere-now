import { TOKYO } from "./__fixtures__/ephemeris";
import { minutesUntil, nextSunEvent } from "./sunEvents";

const LONDON = { lat: 51.5074, lng: -0.1278 };
const TROMSO = { lat: 69.6492, lng: 18.9553 };

describe("nextSunEvent", () => {
  it("finds the sunrise that the JPL Horizons altitudes put at 04:25:49 in Tokyo", () => {
    // Between -0.978° at 19:25 and -0.802° at 19:26 UTC the sun passes -0.833° at 19:25:49.
    expect(nextSunEvent(new Date("2026-06-20T15:00:00Z"), TOKYO)).toEqual({
      kind: "sunrise",
      at: new Date("2026-06-20T19:26:00Z"),
    });
  });

  it("finds the sunset while the sun is up", () => {
    // Published for London on 21 December 2024: sunrise 08:04, sunset 15:53 (GMT).
    const { kind, at } = nextSunEvent(new Date("2024-12-21T12:00:00Z"), LONDON);
    expect(kind).toBe("sunset");
    expect(Math.abs(at!.getTime() - Date.UTC(2024, 11, 21, 15, 53))).toBeLessThanOrEqual(60_000);
  });

  it("goes on to the next day's sunrise after sunset", () => {
    const { kind, at } = nextSunEvent(new Date("2024-12-20T20:00:00Z"), LONDON);
    expect(kind).toBe("sunrise");
    expect(Math.abs(at!.getTime() - Date.UTC(2024, 11, 21, 8, 4))).toBeLessThanOrEqual(60_000);
  });

  it("says that no crossing comes during the midnight sun and the polar night", () => {
    expect(nextSunEvent(new Date("2026-06-21T12:00:00Z"), TROMSO)).toEqual({
      kind: "sunset",
      at: null,
    });
    expect(nextSunEvent(new Date("2026-12-21T12:00:00Z"), TROMSO)).toEqual({
      kind: "sunrise",
      at: null,
    });
  });
});

describe("minutesUntil", () => {
  const at = new Date("2026-12-23T07:32:00Z");

  it("agrees with the difference between the two times on screen", () => {
    expect(minutesUntil(new Date("2026-12-23T06:44:00Z"), at)).toBe(48);
    expect(minutesUntil(new Date("2026-12-23T06:44:50Z"), at)).toBe(48);
  });

  it("does not go below zero when the rounded time has just passed", () => {
    expect(minutesUntil(new Date("2026-12-23T07:33:00Z"), at)).toBe(0);
  });
});

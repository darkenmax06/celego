import { describe, expect, it } from "vitest";
import { buildTimeline, distanceMeters, precisePoints, splitByGaps } from "@/lib/mdm-route";

const START = Date.parse("2026-12-29T14:00:00Z");
/** One point per minute; `east` in meters from the start. */
const at = (minute: number, east = 0, accuracy = 10) => ({
  capturedAt: new Date(START + minute * 60_000).toISOString(),
  latitude: 18.48,
  longitude: -69.93 + east / 105_580,
  accuracy,
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const minutes = (entry: { from: string; to: string }) => (Date.parse(entry.to) - Date.parse(entry.from)) / 60_000;

it("measures distance", () => {
  expect(distanceMeters(at(0), at(0, 1000))).toBeCloseTo(1000, -1);
});

it("splits a route only where the phone was silent for over five minutes", () => {
  expect(splitByGaps([0, 1, 6, 11.1, 12].map((m) => at(m))).map((part) => part.length)).toEqual([3, 2]);
  expect(splitByGaps([])).toEqual([]);
});

it("ignores imprecise fixes unless there is nothing better", () => {
  expect(precisePoints([at(0), at(1, 0, 400)])).toHaveLength(1);
  expect(precisePoints([at(0, 0, 400)])).toHaveLength(1);
});

describe("buildTimeline", () => {
  it("tells stops, trips and silences apart, without holes between them", () => {
    const timeline = buildTimeline([
      ...range(0, 10).map((m) => at(m, (m % 2) * 20)), // parked, drifting 20 m
      ...range(11, 15).map((m) => at(m, (m - 10) * 400)), // drives 2 km
      ...range(16, 25).map((m) => at(m, 2000)), // parked again
      ...range(45, 47).map((m) => at(m, 2000 + (m - 44) * 400)), // back after 20 minutes of silence
    ]);
    expect(timeline.map((item) => item.kind)).toEqual(["stop", "move", "stop", "gap", "move"]);
    expect(timeline.map(minutes)).toEqual([10, 5, 10, 20, 2]);
    expect(timeline[1].meters).toBeCloseTo(2000, -2);
    for (let i = 1; i < timeline.length; i += 1) expect(timeline[i].from).toBe(timeline[i - 1].to);
  });

  it("does not break a stop because of one bad fix", () => {
    const timeline = buildTimeline(range(0, 20).map((m) => at(m, m === 10 ? 140 : 0)));
    expect(timeline.map((item) => item.kind)).toEqual(["stop"]);
    expect(minutes(timeline[0])).toBe(20);
  });

  it("does not call slow traffic a stop, and handles tiny days", () => {
    expect(buildTimeline(range(0, 20).map((m) => at(m, m * 60))).map((item) => item.kind)).toEqual(["move"]);
    expect(buildTimeline([])).toEqual([]);
    expect(buildTimeline([at(0)])).toEqual([]);
  });
});

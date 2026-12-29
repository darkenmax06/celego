import { expect, it } from "vitest";
import { splitByGaps } from "@/lib/mdm-route";

it("splits a route only where the phone was silent for over five minutes", () => {
  const at = (time: string) => ({ capturedAt: `2026-12-29T${time}Z`, latitude: 18, longitude: -69 });
  const points = ["14:00:00", "14:01:00", "14:06:00", "14:11:01", "14:12:00"].map(at);
  expect(splitByGaps(points).map((part) => part.length)).toEqual([3, 2]);
  expect(splitByGaps([])).toEqual([]);
});

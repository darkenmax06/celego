type Point = { capturedAt: string; latitude: number; longitude: number };

/** Longer silences are drawn apart: the phone may have taken any road meanwhile. */
const GAP_MS = 5 * 60_000;

/** Splits a day's points where the phone stopped reporting. */
export function splitByGaps<T extends Point>(points: T[]): T[][] {
  const parts: T[][] = [];
  let previous = -Infinity;
  for (const point of points) {
    const time = Date.parse(point.capturedAt);
    if (time - previous > GAP_MS) parts.push([]);
    parts[parts.length - 1].push(point);
    previous = time;
  }
  return parts;
}

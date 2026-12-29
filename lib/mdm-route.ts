type Point = { capturedAt: string; latitude: number; longitude: number; accuracy?: number | null };

/** Longer silences are drawn apart: the phone may have taken any road meanwhile. */
const GAP_MS = 5 * 60_000;
/** Staying this long inside the radius is a stop; a parked phone still drifts a few meters. */
const STOP_MS = 5 * 60_000;
const STOP_RADIUS_M = 80;
/** Worse fixes (indoors, only the cell tower) would draw trips that never happened. */
const MAX_ACCURACY_M = 150;

export type TimelineEntry = {
  kind: "stop" | "move" | "gap";
  from: string;
  to: string;
  /** Road covered while moving; straight distance across a gap. */
  meters: number;
  latitude: number;
  longitude: number;
};

const ms = (point: Point) => Date.parse(point.capturedAt);

export function distanceMeters(a: Omit<Point, "capturedAt">, b: Omit<Point, "capturedAt">) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

/** Drops imprecise fixes, unless the day has nothing better. */
export function precisePoints<T extends Point>(points: T[]): T[] {
  const precise = points.filter((point) => (point.accuracy ?? 0) <= MAX_ACCURACY_M);
  return precise.length ? precise : points;
}

/** Splits a day's points where the phone stopped reporting. */
export function splitByGaps<T extends Point>(points: T[]): T[][] {
  const parts: T[][] = [];
  let previous = -Infinity;
  for (const point of points) {
    const time = ms(point);
    if (time - previous > GAP_MS) parts.push([]);
    parts[parts.length - 1].push(point);
    previous = time;
  }
  return parts;
}

function pathMeters(points: Point[]) {
  return points.slice(1).reduce((sum, point, index) => sum + distanceMeters(points[index], point), 0);
}

function entry(kind: TimelineEntry["kind"], points: Point[]): TimelineEntry {
  const middle = points[Math.floor(points.length / 2)];
  return {
    kind,
    from: points[0].capturedAt,
    to: points[points.length - 1].capturedAt,
    meters: kind === "stop" ? 0 : pathMeters(points),
    latitude: middle.latitude,
    longitude: middle.longitude,
  };
}

/** Turns a day's points, oldest first, into stops, trips and silences. */
export function buildTimeline(points: Point[]): TimelineEntry[] {
  const timeline: TimelineEntry[] = [];
  const add = (next: TimelineEntry) => {
    const [stop, move] = timeline.slice(-2);
    // A bad fix in the middle of a stop looks like a short trip back to the same place.
    if (
      next.kind === "stop" &&
      stop?.kind === "stop" &&
      move?.kind === "move" &&
      Date.parse(move.to) - Date.parse(move.from) <= STOP_MS &&
      distanceMeters(stop, next) <= STOP_RADIUS_M
    ) {
      timeline.pop();
      stop.to = next.to;
      return;
    }
    timeline.push(next);
  };

  let previous: Point[] = [];
  for (const part of splitByGaps(points)) {
    if (previous.length) add(entry("gap", [previous[previous.length - 1], part[0]]));
    let moveStart = 0;
    let index = 0;
    while (index < part.length) {
      let end = index;
      while (end + 1 < part.length && distanceMeters(part[index], part[end + 1]) <= STOP_RADIUS_M) end += 1;
      if (ms(part[end]) - ms(part[index]) >= STOP_MS) {
        if (index > moveStart) add(entry("move", part.slice(moveStart, index + 1)));
        add(entry("stop", part.slice(index, end + 1)));
        moveStart = end;
        index = end + 1;
      } else {
        index += 1;
      }
    }
    if (part.length - 1 > moveStart) add(entry("move", part.slice(moveStart)));
    previous = part;
  }
  return timeline;
}

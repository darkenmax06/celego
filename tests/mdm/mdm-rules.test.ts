import { describe, expect, it } from "vitest";
import {
  acceptPositions,
  effectiveApps,
  enrollSchema,
  isWithinWorkHours,
  localDayRange,
  mdmProblem,
  MDM_DELIVERY_APP,
  syncSchema,
} from "@/lib/mdm";

const config = { workStartMinutes: 480, workEndMinutes: 1080, workDays: [1, 2, 3, 4, 5, 6] };
// Tuesday 2026-12-29 10:00 in Santo Domingo.
const now = new Date("2026-12-29T14:00:00Z");
const device = { id: "d1", messengerId: "m1", assignedAt: new Date("2026-12-28T12:00:00Z") };
const point = (capturedAt: string, extra = {}) => ({
  latitude: 18.48,
  longitude: -69.93,
  capturedAt: Date.parse(capturedAt),
  ...extra,
});

describe("isWithinWorkHours", () => {
  it.each([
    ["2026-12-29T11:59:00Z", false], // 07:59
    ["2026-12-29T12:00:00Z", true], // 08:00
    ["2026-12-29T21:59:00Z", true], // 17:59
    ["2026-12-29T22:00:00Z", false], // 18:00
    ["2026-12-27T14:00:00Z", false], // Sunday
  ])("%s -> %s", (when, expected) => {
    expect(isWithinWorkHours(config, new Date(when))).toBe(expected);
  });

  it("uses the local day, not the UTC day", () => {
    const night = { workStartMinutes: 0, workEndMinutes: 1440, workDays: [6] };
    // Sunday 02:00 UTC is still Saturday 22:00.
    expect(isWithinWorkHours(night, new Date("2026-12-27T02:00:00Z"))).toBe(true);
  });
});

it("bounds a day in Santo Domingo time", () => {
  expect(localDayRange("2026-12-29")).toEqual({
    gte: new Date("2026-12-29T04:00:00Z"),
    lt: new Date("2026-12-30T04:00:00Z"),
  });
  for (const bad of ["", "29/12/2026", "2026-02-31", "2026-13-01"]) expect(localDayRange(bad)).toBeNull();
});

describe("acceptPositions", () => {
  it("keeps good points and drops only the bad ones", () => {
    const accepted = acceptPositions(
      [
        point("2026-12-29T13:59:00Z", { battery: 80.4, speed: -1 }),
        point("2026-12-29T03:00:00Z"), // off hours
        point("2026-12-29T15:00:00Z"), // future
        point("2026-12-28T11:00:00Z"), // before the phone was assigned
        { ...point("2026-12-29T13:58:00Z"), latitude: 95 },
        "garbage",
      ],
      device,
      config,
      now,
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ messengerId: "m1", mdmDeviceId: "d1", battery: 80, speed: null });
  });
});

describe("phone reports", () => {
  it("removes NUL characters and invalid packages instead of refusing the report", () => {
    const parsed = syncSchema.parse({ modelName: "A\u000015", blockedApps: ["com.a.b", "no spaces allowed"] });
    expect(parsed.modelName).toBe("A15");
    expect(parsed.blockedApps).toEqual(["com.a.b"]);
  });

  it("names an app without label after its package", () => {
    const parsed = enrollSchema.parse({ code: "x", installedApps: [{ package: "com.a.b" }, { package: "bad" }] });
    expect(parsed.installedApps).toEqual([{ package: "com.a.b", label: "com.a.b" }]);
  });
});

it("adds the delivery app only for messengers that deliver", () => {
  expect(effectiveApps(["com.whatsapp"], "FIJO_CON_ENTREGAS")).toEqual([MDM_DELIVERY_APP, "com.whatsapp"]);
  expect(effectiveApps(["com.whatsapp"], "FIJO_SIN_ENTREGAS")).toEqual(["com.whatsapp"]);
});

describe("mdmProblem", () => {
  const healthy = {
    status: "MANAGED" as const,
    lastSyncAt: now,
    policyActive: true,
    locationOn: true,
    mobileDataOn: true,
    screenLockOn: true,
    kioskEnabled: false,
    kioskActive: false,
  };
  it("is quiet for a healthy phone and for one that is not managed", () => {
    expect(mdmProblem(healthy, config, now)).toBeNull();
    expect(mdmProblem({ ...healthy, status: "RELEASED", locationOn: false }, config, now)).toBeNull();
  });
  it("reports silence only during work hours", () => {
    const silent = { ...healthy, lastSyncAt: new Date("2026-12-29T13:00:00Z") };
    expect(mdmProblem(silent, config, now)).toContain("Sin contacto");
    expect(mdmProblem(silent, config, new Date("2026-12-30T03:00:00Z"))).toBeNull();
    // The day just started: the phone has not had 15 minutes yet.
    expect(mdmProblem(silent, config, new Date("2026-12-30T12:05:00Z"))).toBeNull();
  });
  it("reports a kiosk that was asked for but is not active", () => {
    expect(mdmProblem({ ...healthy, kioskEnabled: true }, config, now)).toContain("kiosko");
  });
});

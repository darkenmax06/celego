import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateMany, device } = vi.hoisted(() => ({
  updateMany: vi.fn(),
  device: {
    id: "device-1", messengerId: "messenger-1", status: "MANAGED", pendingCommand: "WIPE" as string | null,
    messenger: { activo: true },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { mdmDevice: { updateMany }, messengerPosition: {} } }));
vi.mock("@/lib/audit", () => ({ tryWriteAuditEvent: vi.fn() }));
vi.mock("@/lib/mdm-store", () => ({
  findMdmDeviceByToken: async () => device,
  getMdmConfig: async () => ({}),
}));
vi.mock("@/lib/mdm", async (original) => ({
  ...(await original<typeof import("@/lib/mdm")>()),
  acceptPositions: () => [],
  buildPolicy: (d: { pendingCommand: string | null }) => ({ command: d.pendingCommand }),
}));

import { POST } from "@/app/api/mdm/sync/route";

const sync = async (body: object) =>
  (await POST(new Request("http://x/api/mdm/sync", { method: "POST", body: JSON.stringify(body) }))).json();
const written = () => updateMany.mock.calls.map(([call]) => call.data);

describe("phone commands", () => {
  beforeEach(() => {
    updateMany.mockReset();
    device.pendingCommand = "WIPE";
  });

  it("keeps the phone and the order when a wipe is confirmed, since it may fail", async () => {
    expect(await sync({ commandDone: "WIPE" })).toEqual({ command: null });
    for (const data of written()) {
      expect(data).not.toHaveProperty("status");
      expect(data).not.toHaveProperty("tokenHash");
      expect(data).not.toHaveProperty("pendingCommand");
    }
  });

  it("orders the wipe again when the phone still reports", async () => {
    expect(await sync({})).toEqual({ command: "WIPE" });
  });

  it("clears a confirmed screen lock", async () => {
    device.pendingCommand = "LOCK";
    await sync({ commandDone: "LOCK" });
    expect(written()).toContainEqual({ pendingCommand: null });
  });
});

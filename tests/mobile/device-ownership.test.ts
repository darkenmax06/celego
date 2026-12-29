import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWN = "cmqcwm1z5000tqv4h5ijg6bzn";
const OTHER = "cmqcwm1z5000tqv4h5ijg6oth";
const mocks = vi.hoisted(() => ({
  messenger: { findUnique: vi.fn() },
  mobileDevice: { findUnique: vi.fn(), upsert: vi.fn() },
  session: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { messenger: mocks.messenger, mobileDevice: mocks.mobileDevice },
}));
vi.mock("@/lib/mobile-session", () => ({ requireMobileSession: mocks.session }));
import { POST } from "@/app/api/mobile/devices/route";

async function register(role: string, existing: { status: string; messengerId: string | null } | null) {
  mocks.session.mockResolvedValue({ session: { user: { id: "u1", role, messengerId: OWN } } });
  mocks.mobileDevice.findUnique.mockResolvedValue(existing);
  const response = await POST(
    new NextRequest("http://localhost/api/mobile/devices", {
      method: "POST",
      body: JSON.stringify({ deviceId: "DEV-123456" }),
    }),
  );
  return response?.status;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.messenger.findUnique.mockResolvedValue({ id: OWN, activo: true });
  mocks.mobileDevice.upsert.mockResolvedValue({ createdAt: new Date(), updatedAt: new Date(), lastSeenAt: null });
});

describe("POST /api/mobile/devices ownership", () => {
  it.each([
    ["another messenger's phone", { status: "ACTIVE", messengerId: OTHER }],
    ["an active phone left without messenger", { status: "ACTIVE", messengerId: null }],
  ])("does not let a messenger take %s", async (_name, existing) => {
    expect(await register("MENSAJERO", existing)).toBe(403);
    expect(mocks.mobileDevice.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["a new phone", null],
    ["its own phone", { status: "ACTIVE", messengerId: OWN }],
    ["an unassigned pending phone", { status: "PENDING", messengerId: null }],
  ])("lets a messenger register %s", async (_name, existing) => {
    expect(await register("MENSAJERO", existing)).toBe(201);
  });

  it("lets an admin hand a phone over", async () => {
    expect(await register("ADMIN", { status: "ACTIVE", messengerId: OTHER })).toBe(201);
  });
});

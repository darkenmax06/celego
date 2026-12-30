import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const ID = "3f0d7c1e-9c57-4a52-9e0e-0b7d3b0f6a11";
const CARD = "cmqcwm1yu000rqv4hpktmnfca";
const OWN = "messenger-own";
const mocks = vi.hoisted(() => ({
  deliveryProof: { findUnique: vi.fn(), create: vi.fn() },
  mobileDevice: { findUnique: vi.fn() },
  card: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  routeItem: { findFirst: vi.fn() },
  cardStatusLog: { create: vi.fn() },
  applyCardTransition: vi.fn(),
  applyItemOutcome: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { ...mocks, $transaction: (run: (tx: unknown) => unknown) => run({ ...mocks, $queryRaw: vi.fn() }) },
}));
vi.mock("@/lib/mobile-session", () => ({
  requireMobileSession: async () => ({ session: { user: { id: "u1", role: "MENSAJERO", messengerId: OWN } } }),
}));
vi.mock("@/lib/card-transition", () => ({ applyCardTransition: mocks.applyCardTransition }));
vi.mock("@/lib/item-outcome-service", () => ({ applyItemOutcome: mocks.applyItemOutcome }));
vi.mock("@/lib/card-transition-observer", () => ({ emitTransitionObservations: async () => undefined }));
import { POST } from "@/app/api/mobile/entregas/route";

const storage = mkdtempSync(join(tmpdir(), "celego-proofs-"));
process.env.APP_STORAGE_DIR = storage;
afterAll(() => rmSync(storage, { recursive: true, force: true }));
const files = () => (readdirSync(storage, { recursive: true }) as string[]).filter((name) => name.endsWith(".jpg"));

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
function send(overrides: Record<string, string | Uint8Array<ArrayBuffer>> = {}) {
  const form = new FormData();
  const fields = {
    id: ID, cardId: CARD, deviceId: "DEV-123456", capturedAt: "2026-12-29T14:00:00.000Z",
    latitude: "18.48", longitude: "-69.93", receipt: JPEG, idPhoto: JPEG, ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, typeof value === "string" ? value : new Blob([value], { type: "image/jpeg" }));
  }
  return POST(
    new NextRequest("http://localhost/api/mobile/entregas", { method: "POST", body: form }),
  ) as Promise<Response>;
}
const card = (extra = {}) => ({
  id: CARD, status: "EN_RUTA", currentMessengerId: OWN, lastAssignedMessengerId: OWN,
  hasContract: false, contractImageAt: null, ...extra,
});
function setCard(value: object) {
  mocks.card.findUnique.mockResolvedValue(value);
  mocks.card.findUniqueOrThrow.mockResolvedValue(value);
}

beforeEach(() => {
  vi.clearAllMocks();
  rmSync(storage, { recursive: true, force: true });
  mkdirSync(storage);
  mocks.deliveryProof.findUnique.mockResolvedValue(null);
  mocks.deliveryProof.create.mockResolvedValue({});
  mocks.mobileDevice.findUnique.mockResolvedValue({ id: "d1", status: "ACTIVE", messengerId: OWN });
  mocks.routeItem.findFirst.mockResolvedValue(null);
  setCard(card());
});

describe("POST /api/mobile/entregas", () => {
  it("stores both photos with the place and delivers the card", async () => {
    expect((await send()).status).toBe(201);
    expect(files()).toHaveLength(2);
    expect(mocks.deliveryProof.create.mock.calls[0][0].data).toMatchObject({ id: ID, latitude: 18.48, longitude: -69.93 });
    expect(mocks.applyCardTransition.mock.calls[0][0]).toMatchObject({ nextStatus: "ENTREGA_DIGITAL" });
  });

  it("closes the item when the card is on a route", async () => {
    mocks.routeItem.findFirst.mockResolvedValue({ id: "item-1" });
    mocks.applyItemOutcome.mockResolvedValue({ observation: null });
    expect((await send()).status).toBe(201);
    expect(mocks.applyItemOutcome.mock.calls[0][0]).toMatchObject({ domain: "ROUTE", itemId: "item-1", result: "ACUSE_RECIBIDO", digitalDelivery: true });
    expect(mocks.applyCardTransition).not.toHaveBeenCalled();
  });

  it("does not hide a missing contract", async () => {
    setCard(card({ hasContract: true }));
    await send();
    expect(mocks.applyCardTransition.mock.calls[0][0]).toMatchObject({ nextStatus: "ENTREGA_DIGITAL_SIN_CONTRATO" });
  });

  it("answers a resent delivery without repeating it", async () => {
    mocks.deliveryProof.findUnique.mockResolvedValue({ messengerId: OWN, cardId: CARD });
    expect((await send()).status).toBe(200);
    expect(mocks.deliveryProof.create).not.toHaveBeenCalled();
    expect(files()).toHaveLength(0);
  });

  it.each([
    ["already closed", card({ status: "RETORNADA" })],
    ["reassigned while offline", card({ currentMessengerId: "other" })],
  ])("keeps the photos but not the status of a card %s", async (_name, value) => {
    setCard(value);
    const response = await send();
    expect(await response.json()).toEqual({ ok: true, applied: false });
    expect(files()).toHaveLength(2);
    expect(mocks.applyCardTransition).not.toHaveBeenCalled();
  });

  it("refuses another messenger's card and phone", async () => {
    setCard(card({ currentMessengerId: "other", lastAssignedMessengerId: "other" }));
    expect((await send()).status).toBe(403);
    setCard(card());
    mocks.mobileDevice.findUnique.mockResolvedValue({ id: "d1", status: "ACTIVE", messengerId: "other" });
    expect((await send()).status).toBe(403);
    mocks.mobileDevice.findUnique.mockResolvedValue({ id: "d1", status: "REVOKED", messengerId: OWN });
    expect((await send()).status).toBe(403);
    expect(files()).toHaveLength(0);
  });

  it("requires two real JPEG photos", async () => {
    expect((await send({ idPhoto: new Uint8Array([0x3c, 0x68, 0x74, 0x6d]) })).status).toBe(400);
    expect(mocks.deliveryProof.create).not.toHaveBeenCalled();
  });

  it("leaves no files behind when saving fails", async () => {
    mocks.deliveryProof.create.mockRejectedValue(new Error("db down"));
    await expect(send()).rejects.toThrow("db down");
    expect(files()).toHaveLength(0);
  });
});

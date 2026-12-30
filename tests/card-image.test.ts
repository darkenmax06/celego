import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ card: { count: vi.fn() }, cardImage: { createMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks }));
import { attachCardImage } from "@/lib/card-image";
import { cardImageName, peelFileTags, splitCardImageName } from "@/lib/contract-image";

const storage = mkdtempSync(join(tmpdir(), "celego-images-"));
process.env.APP_STORAGE_DIR = storage;
afterAll(() => rmSync(storage, { recursive: true, force: true }));
const stored = () => (readdirSync(storage, { recursive: true }) as string[]).filter((name) => /\.\w+$/.test(name));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1];
const attach = (bytes: number[], fileName = "ANA 1234 (C).png") =>
  attachCardImage({ cardId: "c1", fileName, file: new File([new Uint8Array(bytes)], fileName), userId: "u1" });

beforeEach(() => {
  rmSync(join(storage, "delivery-proofs"), { recursive: true, force: true });
  mocks.card.count.mockResolvedValue(1);
  mocks.cardImage.createMany.mockResolvedValue({ count: 1 });
});

it("stores the image with its card", async () => {
  expect(await attach(PNG)).toBe("OK");
  expect(mocks.cardImage.createMany.mock.calls.at(-1)![0].data[0]).toMatchObject({ cardId: "c1", isContract: true, uploadedById: "u1" });
  expect(stored()).toHaveLength(1);
  expect(stored()[0]).toMatch(/\.png$/);
});

it("leaves no file behind when the image was already there or cannot be saved", async () => {
  mocks.cardImage.createMany.mockResolvedValue({ count: 0 });
  expect(await attach(PNG)).toBe("OK");
  mocks.cardImage.createMany.mockRejectedValue(new Error("db down"));
  await expect(attach(PNG)).rejects.toThrow("db down");
  expect(stored()).toHaveLength(0);
});

it("refuses what is not an image and unknown cards", async () => {
  expect(await attach([0x3c, 0x73, 0x76, 0x67])).toBe("INVALID");
  mocks.card.count.mockResolvedValue(0);
  expect(await attach(PNG)).toBe("NOT_FOUND");
  expect(stored()).toHaveLength(0);
});

it("reads back the names it writes", () => {
  const name = cardImageName("PETRONILA  AQUINO", "4000000000008986");
  expect(name).toBe("PETRONILA AQUINO 8986");
  expect(splitCardImageName(peelFileTags(`${name} (C) (1).jpg`).base)).toEqual({ name: "PETRONILA AQUINO", last4: "8986" });
  expect(splitCardImageName("4000 8986")).toBeNull();
});

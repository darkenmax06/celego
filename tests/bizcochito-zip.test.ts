import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bizcochitoBatch: { findUnique: vi.fn() },
  deliveryProof: { findMany: vi.fn() },
  bizcochitoItem: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks }));
import { bizcochitoZip } from "@/lib/bizcochito-zip";

const storage = mkdtempSync(join(tmpdir(), "celego-zip-"));
process.env.APP_STORAGE_DIR = storage;
afterAll(() => rmSync(storage, { recursive: true, force: true }));

const at = (day: number) => new Date(Date.UTC(2026, 11, day));
const item = (cardId: string, sequence: number, cliente: string) => ({
  cardId, sequence, snapshot: { cliente, tc: "4000000000001234" },
});
const proof = (cardId: string, day: number, file: string) => ({
  cardId, receivedAt: at(day), receiptPath: `${file}-r.jpg`, idPath: `${file}-i.jpg`,
});

beforeEach(() => {
  mkdirSync(storage, { recursive: true });
  for (const name of ["new-r", "new-i", "old-r", "old-i", "lost-r"]) writeFileSync(join(storage, `${name}.jpg`), name);
  mocks.bizcochitoItem.findMany.mockResolvedValue([]);
  mocks.bizcochitoBatch.findUnique.mockResolvedValue({
    code: "BIZ-1", generatedAt: at(20), originalFileName: "BIZ-1.xlsx", originalFile: Buffer.from("excel"),
    items: [item("a", 1, "JUAN/PÉREZ"), item("b", 2, "SIN FOTOS"), item("c", 3, "ANA")],
  });
});

const open = async () => {
  const result = (await bizcochitoZip("batch"))!;
  const zip = await JSZip.loadAsync(await new Response(result.body).arrayBuffer());
  const files = Object.values(zip.files).filter((file) => !file.dir).map((file) => file.name);
  return { result, zip, files };
};

it("puts the Excel beside a folder with the photos, without the card number", async () => {
  mocks.deliveryProof.findMany.mockResolvedValue([proof("a", 15, "new"), proof("a", 10, "old")]);
  const { result, zip, files } = await open();
  expect(files).toEqual(["BIZ-1.xlsx", "imagenes/001 JUAN PÉREZ 1234 - acuse.jpg", "imagenes/001 JUAN PÉREZ 1234 - cedula.jpg"]);
  expect(await zip.file("BIZ-1.xlsx")!.async("string")).toBe("excel");
  expect(await zip.file(files[1])!.async("string")).toBe("new-r");
  expect(result.withPhotos).toBe(1);
});

it("does not repeat the photos already reported in an earlier Bizcochito", async () => {
  mocks.deliveryProof.findMany.mockResolvedValue([proof("a", 10, "old")]);
  mocks.bizcochitoItem.findMany.mockResolvedValue([{ cardId: "a", batch: { generatedAt: at(12) } }]);
  expect((await open()).files).toEqual(["BIZ-1.xlsx"]);
});

it("names the photos that are missing on the server", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.deliveryProof.findMany.mockResolvedValue([proof("c", 15, "lost")]);
  const { zip, files } = await open();
  expect(files).toContain("imagenes/003 ANA 1234 - acuse.jpg");
  expect(await zip.file("imagenes/FALTAN.txt")!.async("string")).toContain("003 ANA 1234 - cedula.jpg");
});

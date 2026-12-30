import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import JSZip from "jszip";
import type { BizcochitoSnapshot } from "@/lib/bizcochito";
import { cardImageName } from "@/lib/contract-image";
import { appStorageDir } from "@/lib/payroll/period-report";
import { prisma } from "@/lib/prisma";

export const PHOTO_FOLDER = "imagenes";

/**
 * The original Excel of a Bizcochito beside the images of its cards: the photos
 * that messengers sent from the app and the images that the office processed.
 * They are named "CUSTOMER 1234 (1)", which Celego can process again, and are read
 * one by one while the zip downloads.
 */
export async function bizcochitoZip(batchId: string) {
  const batch = await prisma.bizcochitoBatch.findUnique({
    where: { id: batchId },
    select: {
      code: true,
      generatedAt: true,
      originalFileName: true,
      originalFile: true,
      items: { select: { cardId: true, sequence: true, snapshot: true }, orderBy: { sequence: "asc" } },
    },
  });
  if (!batch?.originalFile?.length) return null;

  const cardIds = batch.items.map((item) => item.cardId);
  const [proofs, images, otherItems] = await Promise.all([
    prisma.deliveryProof.findMany({
      where: { cardId: { in: cardIds } },
      orderBy: { receivedAt: "desc" },
      select: { cardId: true, receivedAt: true, receiptPath: true, idPath: true },
    }),
    prisma.cardImage.findMany({
      where: { cardId: { in: cardIds } },
      orderBy: { createdAt: "asc" },
      select: { cardId: true, createdAt: true, path: true, isContract: true },
    }),
    prisma.bizcochitoItem.findMany({
      where: { cardId: { in: cardIds }, batchId: { not: batchId } },
      select: { cardId: true, batch: { select: { generatedAt: true } } },
    }),
  ]);

  const zip = new JSZip();
  zip.file(batch.originalFileName, batch.originalFile);
  const folder = zip.folder(PHOTO_FOLDER)!;
  const missing: string[] = [];
  const used = new Map<string, number>();
  let withPhotos = 0;
  for (const item of batch.items) {
    // A card delivered again belongs to several Bizcochitos: each has what arrived since the one before.
    // An image that arrives after its Bizcochito still belongs to it.
    const others = otherItems.filter((other) => other.cardId === item.cardId).map((other) => other.batch.generatedAt);
    const since = Math.max(0, ...others.filter((date) => date < batch.generatedAt).map(Number));
    const until = Math.min(Infinity, ...others.filter((date) => date > batch.generatedAt).map(Number));
    const belongs = (date: Date) => date.getTime() > since && date.getTime() <= until;

    const proof = proofs.find((p) => p.cardId === item.cardId && belongs(p.receivedAt));
    const files = [
      ...(proof ? [proof.receiptPath, proof.idPath] : []).map((file) => ({ path: file, isContract: false })),
      ...images.filter((image) => image.cardId === item.cardId && belongs(image.createdAt)),
    ];
    if (files.length) withPhotos += 1;
    const { cliente, tc } = item.snapshot as unknown as BizcochitoSnapshot;
    for (const stored of files) {
      const base = `${cardImageName(cliente, tc)}${stored.isContract ? " (C)" : ""}`;
      // Shared by cards with the same name and last digits, so no file replaces another.
      const number = (used.get(base) ?? 0) + 1;
      used.set(base, number);
      const name = `${base} (${number})${path.extname(stored.path)}`;
      const file = path.join(appStorageDir(), stored.path);
      if (!(await stat(file).catch(() => null))) {
        missing.push(name);
        continue;
      }
      folder.file(name, Readable.from((async function* () { yield await readFile(file); })()));
    }
  }
  if (missing.length) {
    console.error(`${batch.code}: faltan ${missing.length} fotos en el almacenamiento`);
    folder.file("FALTAN.txt", `Fotos que no se encontraron en el servidor:\r\n${missing.join("\r\n")}\r\n`);
  }

  // Photos and the Excel are already compressed.
  const stream = new Readable().wrap(zip.generateNodeStream({ compression: "STORE" }));
  return {
    code: batch.code,
    withPhotos,
    body: Readable.toWeb(stream) as ReadableStream,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${batch.code}.zip"`,
    },
  };
}

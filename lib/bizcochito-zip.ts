import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import JSZip from "jszip";
import type { BizcochitoSnapshot } from "@/lib/bizcochito";
import { appStorageDir } from "@/lib/payroll/period-report";
import { prisma } from "@/lib/prisma";

export const PHOTO_FOLDER = "imagenes";

/** "001 JUAN PEREZ 4207": the row of the Excel, the customer and the last digits. Never the whole card number. */
export function photoBaseName(sequence: number, snapshot: Pick<BizcochitoSnapshot, "cliente" | "tc">) {
  const name = snapshot.cliente.replace(/[\\/:*?"<>|\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${String(sequence).padStart(3, "0")} ${name} ${snapshot.tc.slice(-4)}`;
}

/**
 * The original Excel of a Bizcochito beside the photos that messengers sent from
 * the app for its deliveries. Photos are read one by one while it downloads.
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
  const [proofs, earlier] = await Promise.all([
    prisma.deliveryProof.findMany({
      where: { cardId: { in: cardIds }, receivedAt: { lte: batch.generatedAt } },
      orderBy: { receivedAt: "desc" },
      select: { cardId: true, receivedAt: true, receiptPath: true, idPath: true },
    }),
    prisma.bizcochitoItem.findMany({
      where: { cardId: { in: cardIds }, batch: { generatedAt: { lt: batch.generatedAt } } },
      select: { cardId: true, batch: { select: { generatedAt: true } } },
    }),
  ]);

  const zip = new JSZip();
  zip.file(batch.originalFileName, batch.originalFile);
  const folder = zip.folder(PHOTO_FOLDER)!;
  const missing: string[] = [];
  let withPhotos = 0;
  for (const item of batch.items) {
    // A card delivered again must not carry the photos of the delivery already reported.
    const reportedAt = Math.max(0, ...earlier.filter((e) => e.cardId === item.cardId).map((e) => e.batch.generatedAt.getTime()));
    const proof = proofs.find((p) => p.cardId === item.cardId && p.receivedAt.getTime() > reportedAt);
    if (!proof) continue;
    withPhotos += 1;
    const base = photoBaseName(item.sequence, item.snapshot as unknown as BizcochitoSnapshot);
    for (const [kind, relative] of [["acuse", proof.receiptPath], ["cedula", proof.idPath]]) {
      const name = `${base} - ${kind}.jpg`;
      const file = path.join(appStorageDir(), relative);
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
      "X-Bizcochito-With-Photos": String(withPhotos),
    },
  };
}

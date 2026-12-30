import { createHash } from "node:crypto";
import { peelFileTags } from "@/lib/contract-image";
import { deletePhotos, MAX_PHOTO_BYTES, storePhoto } from "@/lib/delivery-proof";
import { prisma } from "@/lib/prisma";

export const IMAGE_TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** Reads the type from the content, not from the name the browser sends. */
export function imageExtension(data: Buffer) {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

/** Keeps an image that the office processed with its card. The same image sent again is not repeated. */
export async function attachCardImage(input: { cardId: string; fileName: string; file: File; userId: string }) {
  if (!input.file.size || input.file.size > MAX_PHOTO_BYTES) return "INVALID" as const;
  const data = Buffer.from(await input.file.arrayBuffer());
  const extension = imageExtension(data);
  if (!extension) return "INVALID" as const;
  if (!(await prisma.card.count({ where: { id: input.cardId } }))) return "NOT_FOUND" as const;

  const sha256 = createHash("sha256").update(data).digest("hex");
  const path = await storePhoto(data, new Date(), extension);
  const { count } = await prisma.cardImage
    .createMany({
      data: [{
        cardId: input.cardId,
        fileName: input.fileName,
        isContract: peelFileTags(input.fileName).isContract,
        path,
        sha256,
        uploadedById: input.userId,
      }],
      skipDuplicates: true,
    })
    .catch(async (error) => {
      await deletePhotos([path]);
      throw error;
    });
  if (!count) await deletePhotos([path]);
  return "OK" as const;
}

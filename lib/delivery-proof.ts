import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { appStorageDir } from "@/lib/payroll/period-report";

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** The app only sends JPEG; the content is checked, not the name or type it claims. */
export async function readJpeg(value: FormDataEntryValue | null) {
  if (!(value instanceof File) || value.size === 0 || value.size > MAX_PHOTO_BYTES) return null;
  const data = Buffer.from(await value.arrayBuffer());
  return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? data : null;
}

/** Saves a photo under a new name and returns its path inside the storage dir. */
export async function storePhoto(data: Buffer, now: Date, extension = "jpg") {
  const relative = `delivery-proofs/${now.toISOString().slice(0, 7)}/${randomUUID()}.${extension}`;
  const absolute = path.join(appStorageDir(), relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, data);
  return relative;
}

export async function deletePhotos(paths: string[]) {
  await Promise.all(paths.map((item) => unlink(path.join(appStorageDir(), item)).catch(() => undefined)));
}

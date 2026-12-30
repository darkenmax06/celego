import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/api-session";
import { attachCardImage } from "@/lib/card-image";
import { MAX_PHOTO_BYTES } from "@/lib/delivery-proof";

const schema = z.object({ cardId: z.string().cuid(), fileName: z.string().trim().min(1).max(255) });

/** Receives one image, after `POST /api/status-digitales` told which card it belongs to. */
export async function POST(request: Request) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES + 64 * 1024) {
    return NextResponse.json({ error: "La imagen pesa más de 8 MB" }, { status: 413 });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const parsed = schema.safeParse({ cardId: form?.get("cardId"), fileName: form?.get("fileName") });
  if (!parsed.success || !(file instanceof File)) {
    return NextResponse.json({ error: "Payload invalido" }, { status: 400 });
  }

  const result = await attachCardImage({ ...parsed.data, file, userId: auth.session.user.id });
  if (result === "NOT_FOUND") return NextResponse.json({ error: "Tarjeta no encontrada" }, { status: 404 });
  if (result === "INVALID") {
    return NextResponse.json({ error: "Se requiere una imagen JPG, PNG o WEBP de hasta 8 MB" }, { status: 400 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}

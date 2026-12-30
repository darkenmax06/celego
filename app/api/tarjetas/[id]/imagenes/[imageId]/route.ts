import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/api-session";
import { IMAGE_TYPES } from "@/lib/card-image";
import { readStoredReport } from "@/lib/payroll/period-report";
import { prisma } from "@/lib/prisma";

/** One image that the office attached to the card. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; imageId: string }> }) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;

  const { id, imageId } = await params;
  const stored = await prisma.cardImage.findFirst({ where: { id: imageId, cardId: id }, select: { path: true } });
  const image = stored ? await readStoredReport(stored.path) : null;
  if (!stored || !image) return NextResponse.json({ error: "Imagen no disponible" }, { status: 404 });

  return new NextResponse(Uint8Array.from(image), {
    headers: {
      "Content-Type": IMAGE_TYPES[stored.path.split(".").pop() ?? ""] ?? "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

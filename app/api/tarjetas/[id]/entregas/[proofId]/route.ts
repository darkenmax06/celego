import { NextRequest, NextResponse } from "next/server";
import { requireApiSession } from "@/lib/api-session";
import { readStoredReport } from "@/lib/payroll/period-report";
import { prisma } from "@/lib/prisma";

/** One photo of a delivery: `?foto=acuse` or `?foto=cedula`. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; proofId: string }> },
) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;

  const { id, proofId } = await params;
  const proof = await prisma.deliveryProof.findFirst({
    where: { id: proofId, cardId: id },
    select: { receiptPath: true, idPath: true },
  });
  const photo = request.nextUrl.searchParams.get("foto");
  const stored = photo === "acuse" ? proof?.receiptPath : photo === "cedula" ? proof?.idPath : null;
  const image = stored ? await readStoredReport(stored) : null;
  if (!image) return NextResponse.json({ error: "Foto no disponible" }, { status: 404 });

  return new NextResponse(Uint8Array.from(image), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

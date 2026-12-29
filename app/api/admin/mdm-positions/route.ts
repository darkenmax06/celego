import { NextRequest, NextResponse } from "next/server";
import { requireApiSession } from "@/lib/api-session";
import { localDayRange } from "@/lib/mdm";
import { prisma } from "@/lib/prisma";

/** One messenger's route for one day. */
export async function GET(request: NextRequest) {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;

  const messengerId = request.nextUrl.searchParams.get("messengerId");
  const capturedAt = localDayRange(request.nextUrl.searchParams.get("day") ?? "");
  if (!messengerId || !capturedAt) {
    return NextResponse.json({ error: "Mensajero y fecha requeridos" }, { status: 400 });
  }
  // At one point a minute a whole day is at most 1,440 rows, plus early repeats.
  const positions = await prisma.messengerPosition.findMany({
    where: { messengerId, capturedAt },
    orderBy: { capturedAt: "asc" },
    take: 5000,
    select: { capturedAt: true, latitude: true, longitude: true, accuracy: true, speed: true, battery: true },
  });
  return NextResponse.json({ positions });
}

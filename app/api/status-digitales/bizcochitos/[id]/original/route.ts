import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/api-session";
import { writeAuditEvent } from "@/lib/audit";
import { bizcochitoZip } from "@/lib/bizcochito-zip";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;

  const { id } = await params;
  const zip = await bizcochitoZip(id);
  if (!zip) {
    return NextResponse.json({ error: "Archivo historico no encontrado" }, { status: 404 });
  }

  await writeAuditEvent({
    entity: "BIZCOCHITO",
    entityId: id,
    action: "DOWNLOAD_ORIGINAL",
    userId: auth.session.user.id,
    details: { code: zip.code, withPhotos: zip.withPhotos },
    request,
  });

  return new NextResponse(zip.body, { headers: zip.headers });
}

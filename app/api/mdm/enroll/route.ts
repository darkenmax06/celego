import { NextResponse } from "next/server";
import { tryWriteAuditEvent } from "@/lib/audit";
import { enrollSchema, hashSecret, newSecret, readPhoneBody } from "@/lib/mdm";
import { prisma } from "@/lib/prisma";

/** Exchanges a one-time code for the token the phone uses from then on. */
export async function POST(request: Request) {
  const body = await readPhoneBody(request, enrollSchema);
  if (!body) return NextResponse.json({ error: "Payload invalido" }, { status: 400 });

  const token = newSecret();
  const tokenHash = hashSecret(token);
  const now = new Date();
  // The code is matched and used up in one statement, so it cannot enroll two phones.
  const enrolled = await prisma.mdmDevice.updateMany({
    where: {
      enrollCodeHash: hashSecret(body.code.trim().toLowerCase()),
      enrollExpiresAt: { gt: now },
      status: "DRAFT",
      messenger: { activo: true },
    },
    data: {
      status: "MANAGED",
      tokenHash,
      enrollCodeHash: null,
      enrollExpiresAt: null,
      pendingCommand: null,
      lastSyncAt: now,
      modelName: body.modelName ?? null,
      osVersion: body.osVersion ?? null,
      appVersion: body.appVersion ?? null,
      installedApps: body.installedApps,
    },
  });
  if (enrolled.count !== 1) {
    return NextResponse.json({ error: "Codigo invalido o vencido" }, { status: 403 });
  }

  const device = await prisma.mdmDevice.findUnique({ where: { tokenHash }, select: { id: true } });
  await tryWriteAuditEvent({
    entity: "MDM_DEVICE",
    entityId: device?.id ?? "unknown",
    action: "ENROLL",
    details: { modelName: body.modelName ?? null },
    request,
  });
  return NextResponse.json({ token });
}

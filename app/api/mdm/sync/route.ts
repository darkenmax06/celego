import { type Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { tryWriteAuditEvent } from "@/lib/audit";
import { acceptPositions, buildPolicy, readPhoneBody, retentionCutoff, syncSchema } from "@/lib/mdm";
import { findMdmDeviceByToken, getMdmConfig } from "@/lib/mdm-store";
import { prisma } from "@/lib/prisma";

/** Stores what the phone reports and answers with the policy it must apply. */
export async function POST(request: Request) {
  const device = await findMdmDeviceByToken(request);
  if (!device) return NextResponse.json({ error: "Token invalido" }, { status: 401 });
  const body = await readPhoneBody(request, syncSchema);
  if (!body) return NextResponse.json({ error: "Payload invalido" }, { status: 400 });

  const now = new Date();
  const config = await getMdmConfig();
  const positions = device.messenger.activo ? acceptPositions(body.positions, device, config, now) : [];
  if (positions.length) {
    await prisma.messengerPosition.createMany({ data: positions, skipDuplicates: true });
    // shortcut: old points are purged when phones report, move it to a timer if the whole fleet can go silent.
    await prisma.messengerPosition.deleteMany({ where: { capturedAt: { lt: retentionCutoff(now) } } });
  }

  const commandDone =
    body.commandDone && body.commandDone === device.pendingCommand ? body.commandDone : null;
  // The phone confirms a wipe just before it, so this does not prove that it was erased. The
  // order stays: an erased phone never reports again, and one that does gets it again.
  const wiping = commandDone === "WIPE";
  const finished = body.released && device.status === "RELEASING";

  const data: Prisma.MdmDeviceUpdateManyMutationInput = {
    lastSyncAt: now,
    policyActive: body.policyActive,
    kioskActive: body.kioskActive,
    locationOn: body.locationOn,
    mobileDataOn: body.mobileDataOn,
    screenLockOn: body.screenLockOn,
    battery: body.battery ?? null,
    blockedApps: body.blockedApps,
    modelName: body.modelName,
    osVersion: body.osVersion,
    appVersion: body.appVersion,
    installedApps: body.installedApps,
  };
  if (finished) Object.assign(data, { status: "RELEASED", tokenHash: null, pendingCommand: null });
  await prisma.mdmDevice.updateMany({ where: { id: device.id }, data });
  if (commandDone && !finished && !wiping) {
    // Conditional: the panel may have replaced the command meanwhile.
    await prisma.mdmDevice.updateMany({
      where: { id: device.id, pendingCommand: commandDone },
      data: { pendingCommand: null },
    });
  }
  if (commandDone || finished) {
    await tryWriteAuditEvent({
      entity: "MDM_DEVICE",
      entityId: device.id,
      action: commandDone ? `${commandDone}_CONFIRMED` : "RELEASED",
      details: { messengerId: device.messengerId },
      request,
    });
  }
  if (finished) return NextResponse.json({ released: true });

  return NextResponse.json(
    buildPolicy({ ...device, pendingCommand: commandDone ? null : device.pendingCommand }, config),
  );
}

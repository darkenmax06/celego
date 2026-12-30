import { type MdmDeviceStatus, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/api-session";
import { writeAuditEvent } from "@/lib/audit";
import {
  effectiveApps,
  hashSecret,
  isMdmMessengerType,
  MDM_ENROLL_HOURS,
  mdmProblem,
  newSecret,
  packageSchema,
} from "@/lib/mdm";
import { getMdmConfig } from "@/lib/mdm-store";
import { prisma } from "@/lib/prisma";

const labelSchema = z.string().trim().max(120).nullable().transform((value) => value || null);

const createSchema = z.object({ messengerId: z.string().cuid(), label: labelSchema });

const settingsSchema = z
  .object({
    label: labelSchema,
    messengerId: z.string().cuid(),
    kioskEnabled: z.boolean(),
    restrictApps: z.boolean(),
    allowedApps: z.array(packageSchema).max(200).transform((apps) => [...new Set(apps)].sort()),
    allowDebugging: z.boolean(),
    allowAccounts: z.boolean(),
  })
  .partial();

const patchSchema = z.union([
  z.object({ id: z.string().cuid(), action: z.enum(["NEW_CODE", "LOCK", "WIPE", "CANCEL_COMMAND", "RELEASE", "CANCEL_RELEASE", "MARK_RELEASED"]) }),
  z.object({ id: z.string().cuid(), settings: settingsSchema }),
]);

// Secrets (tokenHash, enrollCodeHash) are never selected.
const deviceSelect = {
  id: true,
  label: true,
  status: true,
  messengerId: true,
  assignedAt: true,
  messenger: { select: { id: true, nombre: true, activo: true, tipo: true } },
  enrollExpiresAt: true,
  kioskEnabled: true,
  restrictApps: true,
  allowedApps: true,
  allowDebugging: true,
  allowAccounts: true,
  pendingCommand: true,
  modelName: true,
  osVersion: true,
  appVersion: true,
  lastSyncAt: true,
  policyActive: true,
  kioskActive: true,
  locationOn: true,
  mobileDataOn: true,
  screenLockOn: true,
  battery: true,
  installedApps: true,
  blockedApps: true,
  positions: { orderBy: { capturedAt: "desc" }, take: 1, select: { capturedAt: true, latitude: true, longitude: true, accuracy: true } },
} satisfies Prisma.MdmDeviceSelect;

class Refused extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

function errorResponse(error: unknown) {
  if (error instanceof Refused) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
    return NextResponse.json({ error: "Otro cambio estaba en curso. Intenta de nuevo." }, { status: 409 });
  }
  throw error;
}

/** One phone per messenger: two would mix their positions in one route. */
async function requireFreeFixedMessenger(tx: Prisma.TransactionClient, messengerId: string, deviceId?: string) {
  const messenger = await tx.messenger.findUnique({
    where: { id: messengerId },
    select: { activo: true, tipo: true },
  });
  if (!messenger?.activo) throw new Refused("Mensajero no encontrado o archivado", 400);
  if (!isMdmMessengerType(messenger.tipo)) {
    throw new Refused("Solo los mensajeros fijos llevan un teléfono gestionado", 400);
  }
  const other = await tx.mdmDevice.findFirst({
    where: { messengerId, status: { not: "RELEASED" }, id: { not: deviceId } },
    select: { id: true },
  });
  if (other) throw new Refused("Ese mensajero ya tiene un teléfono gestionado");
}

export async function GET() {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;

  const [devices, messengers, config] = await Promise.all([
    prisma.mdmDevice.findMany({
      select: deviceSelect,
      orderBy: [{ status: "asc" }, { messenger: { nombre: "asc" } }],
    }),
    prisma.messenger.findMany({
      where: { activo: true, tipo: { in: ["FIJO_SIN_ENTREGAS", "FIJO_CON_ENTREGAS"] } },
      select: { id: true, nombre: true },
      orderBy: { nombre: "asc" },
    }),
    getMdmConfig(),
  ]);
  const now = new Date();
  return NextResponse.json({
    devices: devices.map(({ positions, assignedAt, ...device }) => ({
      ...device,
      // After a reassignment the last point still belongs to the previous messenger.
      lastPosition: positions[0] && positions[0].capturedAt >= assignedAt ? positions[0] : null,
      problem: mdmProblem(device, config, now),
    })),
    messengers,
    config,
  });
}

export async function POST(request: Request) {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Payload invalido" }, { status: 400 });

  try {
    const device = await prisma.$transaction(
      async (tx) => {
        await requireFreeFixedMessenger(tx, parsed.data.messengerId);
        const created = await tx.mdmDevice.create({ data: parsed.data, select: { id: true } });
        await writeAuditEvent(
          {
            entity: "MDM_DEVICE",
            entityId: created.id,
            action: "CREATE",
            userId: auth.session.user.id,
            actorEmail: auth.session.user.email,
            details: parsed.data,
            request,
          },
          tx,
        );
        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return NextResponse.json({ device }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Payload invalido" }, { status: 400 });
  const payload = parsed.data;

  try {
    const code = await prisma.$transaction(
      async (tx) => {
        const device = await tx.mdmDevice.findUnique({ where: { id: payload.id }, select: deviceSelect });
        if (!device) throw new Refused("Teléfono no encontrado", 404);

        let data: Prisma.MdmDeviceUncheckedUpdateInput;
        let newCode: string | null = null;
        const requireStatus = (...allowed: MdmDeviceStatus[]) => {
          if (!allowed.includes(device.status)) throw new Refused("El estado del teléfono no permite esta acción");
        };

        if ("settings" in payload) {
          data = { ...payload.settings };
          if (payload.settings.messengerId && payload.settings.messengerId !== device.messengerId) {
            await requireFreeFixedMessenger(tx, payload.settings.messengerId, device.id);
            data.assignedAt = new Date();
          }
          const messengerId = payload.settings.messengerId ?? device.messengerId;
          const messenger = await tx.messenger.findUnique({ where: { id: messengerId }, select: { tipo: true } });
          const apps = effectiveApps(payload.settings.allowedApps ?? device.allowedApps, messenger?.tipo ?? null);
          if ((payload.settings.kioskEnabled ?? device.kioskEnabled) && !apps.length) {
            throw new Refused("El modo kiosko necesita al menos una app permitida", 400);
          }
        } else {
          switch (payload.action) {
            case "NEW_CODE":
              requireStatus("DRAFT", "RELEASED");
              await requireFreeFixedMessenger(tx, device.messengerId, device.id);
              newCode = newSecret();
              data = {
                status: "DRAFT",
                enrollCodeHash: hashSecret(newCode),
                enrollExpiresAt: new Date(Date.now() + MDM_ENROLL_HOURS * 3_600_000),
              };
              break;
            case "LOCK":
            case "WIPE":
              requireStatus("MANAGED");
              data = { pendingCommand: payload.action };
              break;
            case "CANCEL_COMMAND":
              data = { pendingCommand: null };
              break;
            case "RELEASE":
              requireStatus("MANAGED");
              data = { status: "RELEASING" };
              break;
            case "CANCEL_RELEASE":
              requireStatus("RELEASING");
              data = { status: "MANAGED" };
              break;
            case "MARK_RELEASED":
              // For a lost or erased phone, which will never confirm by itself.
              if (device.pendingCommand !== "WIPE") requireStatus("RELEASING");
              data = { status: "RELEASED", tokenHash: null, pendingCommand: null };
              break;
          }
        }

        await tx.mdmDevice.update({ where: { id: device.id }, data });
        await writeAuditEvent(
          {
            entity: "MDM_DEVICE",
            entityId: device.id,
            action: "settings" in payload ? "UPDATE" : payload.action,
            userId: auth.session.user.id,
            actorEmail: auth.session.user.email,
            details:
              "settings" in payload
                ? {
                    messengerId: device.messengerId,
                    before: Object.fromEntries(
                      Object.keys(payload.settings).map((key) => [key, device[key as keyof typeof payload.settings]]),
                    ),
                    after: payload.settings,
                  }
                : { messengerId: device.messengerId },
            request,
          },
          tx,
        );
        return newCode;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    // The code is stored hashed, so this is the only time it can be read.
    return NextResponse.json({ ok: true, ...(code ? { code } : {}) });
  } catch (error) {
    return errorResponse(error);
  }
}

import { createHash, randomBytes } from "node:crypto";
import { type MdmConfig, type MdmDevice, type MessengerType } from "@prisma/client";
import { z } from "zod";

export const MDM_DELIVERY_APP = "com.celego.mensajeros";
export const MDM_PING_SECONDS = 60;
export const MDM_RETENTION_DAYS = 90;
export const MDM_ENROLL_HOURS = 24;
export const MDM_MAX_POSITIONS = 500;
const NO_CONTACT_MINUTES = 15;
const MAX_BODY_CHARS = 512 * 1024;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Santo Domingo is UTC-4 all year.
const UTC_OFFSET_MS = 4 * 60 * MINUTE_MS;

const PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
export const packageSchema = z.string().max(255).regex(PACKAGE_PATTERN);

export type WorkHours = Pick<MdmConfig, "workStartMinutes" | "workEndMinutes" | "workDays">;

export function newSecret() {
  return randomBytes(16).toString("hex");
}

export function hashSecret(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function isMdmMessengerType(tipo: MessengerType | null) {
  return tipo === "FIJO_SIN_ENTREGAS" || tipo === "FIJO_CON_ENTREGAS";
}

/** The instants a calendar day (YYYY-MM-DD) starts and ends in Santo Domingo, or null. */
export function localDayRange(day: string) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  // Date.parse rolls some impossible dates over.
  if (Number.isNaN(start) || !new Date(start).toISOString().startsWith(day)) return null;
  return { gte: new Date(start + UTC_OFFSET_MS), lt: new Date(start + UTC_OFFSET_MS + DAY_MS) };
}

export function isWithinWorkHours(config: WorkHours, when: Date) {
  const local = new Date(when.getTime() - UTC_OFFSET_MS);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return (
    config.workDays.includes(local.getUTCDay()) &&
    minutes >= config.workStartMinutes &&
    minutes < config.workEndMinutes
  );
}

/** Phone-made text: Postgres rejects NUL, and a rejected report would be resent forever. */
const phoneText = (max: number) =>
  z
    .string()
    .transform((value) => value.replaceAll("\u0000", "").slice(0, max))
    .optional()
    .catch(undefined);

const batterySchema = z.number().min(0).max(100).transform(Math.round).nullish().catch(null);

const installedAppsSchema = z
  .array(z.unknown())
  .transform((items) =>
    items.slice(0, 1000).flatMap((item) => {
      const app = z.object({ package: packageSchema, label: phoneText(120) }).safeParse(item);
      return app.success ? [{ package: app.data.package, label: app.data.label || app.data.package }] : [];
    }),
  )
  .optional();

const phoneInfo = {
  modelName: phoneText(100),
  osVersion: phoneText(40),
  appVersion: phoneText(40),
  installedApps: installedAppsSchema,
};

export const enrollSchema = z.object({ code: z.string().min(1).max(100), ...phoneInfo });

export const syncSchema = z.object({
  ...phoneInfo,
  policyActive: z.boolean().default(false),
  kioskActive: z.boolean().default(false),
  locationOn: z.boolean().default(false),
  mobileDataOn: z.boolean().default(false),
  screenLockOn: z.boolean().default(false),
  battery: batterySchema,
  blockedApps: z
    .array(z.unknown())
    .transform((items) => items.slice(0, 1000).filter((item) => packageSchema.safeParse(item).success) as string[])
    .default([]),
  commandDone: z.enum(["LOCK", "WIPE"]).nullish(),
  released: z.boolean().default(false),
  positions: z.array(z.unknown()).max(MDM_MAX_POSITIONS).default([]),
});

/** Parses a phone request, or null when it is too big, not JSON or invalid. */
export async function readPhoneBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return null;
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const positionSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).nullish().catch(null),
  speed: z.number().min(0).nullish().catch(null),
  heading: z.number().min(0).max(360).nullish().catch(null),
  battery: batterySchema,
  capturedAt: z.number().int(),
});

/**
 * Points worth storing. Bad ones are dropped one by one: refusing the batch
 * would make the phone resend it forever.
 */
export function acceptPositions(
  raw: unknown[],
  device: Pick<MdmDevice, "id" | "messengerId" | "assignedAt">,
  config: WorkHours,
  now: Date,
) {
  const oldest = Math.max(device.assignedAt.getTime(), now.getTime() - MDM_RETENTION_DAYS * DAY_MS);
  const newest = now.getTime() + 5 * MINUTE_MS;
  return raw.flatMap((item) => {
    const parsed = positionSchema.safeParse(item);
    if (!parsed.success || parsed.data.capturedAt < oldest || parsed.data.capturedAt > newest) return [];
    const capturedAt = new Date(parsed.data.capturedAt);
    if (!isWithinWorkHours(config, capturedAt)) return [];
    return [{ ...parsed.data, capturedAt, messengerId: device.messengerId, mdmDeviceId: device.id }];
  });
}

export function retentionCutoff(now: Date) {
  return new Date(now.getTime() - MDM_RETENTION_DAYS * DAY_MS);
}

/** Apps the phone may use: the chosen ones, plus the delivery app for whoever delivers. */
export function effectiveApps(allowedApps: string[], tipo: MessengerType | null) {
  return [...new Set(tipo === "FIJO_CON_ENTREGAS" ? [...allowedApps, MDM_DELIVERY_APP] : allowedApps)].sort();
}

/** What the phone must apply. The phone keeps its last policy while offline. */
export function buildPolicy(
  device: MdmDevice & { messenger: { nombre: string; activo: boolean; tipo: MessengerType | null } },
  config: WorkHours,
) {
  return {
    release: device.status === "RELEASING",
    command: device.pendingCommand,
    messengerName: device.messenger.nombre,
    kiosk: device.kioskEnabled,
    restrictApps: device.restrictApps,
    allowedApps: effectiveApps(device.allowedApps, device.messenger.tipo),
    allowDebugging: device.allowDebugging,
    allowAccounts: device.allowAccounts,
    tracking: {
      enabled: device.messenger.activo,
      intervalSeconds: MDM_PING_SECONDS,
      timeZone: "America/Santo_Domingo",
      startMinutes: config.workStartMinutes,
      endMinutes: config.workEndMinutes,
      days: config.workDays,
    },
  };
}

/** The most important thing wrong with a managed phone, or null. */
export function mdmProblem(
  device: Pick<
    MdmDevice,
    "status" | "lastSyncAt" | "policyActive" | "locationOn" | "mobileDataOn" | "screenLockOn" | "kioskEnabled" | "kioskActive"
  >,
  config: WorkHours,
  now: Date,
) {
  if (device.status !== "MANAGED") return null;
  const limit = new Date(now.getTime() - NO_CONTACT_MINUTES * MINUTE_MS);
  // Outside work hours the phone reports rarely, so silence is normal.
  if (
    (!device.lastSyncAt || device.lastSyncAt < limit) &&
    isWithinWorkHours(config, now) &&
    isWithinWorkHours(config, limit)
  ) {
    return "Sin contacto en horario laboral";
  }
  if (!device.policyActive) return "Las restricciones no están activas";
  if (!device.locationOn) return "Ubicación apagada";
  if (!device.mobileDataOn) return "Datos móviles apagados";
  if (device.kioskEnabled && !device.kioskActive) return "El modo kiosko no está activo";
  if (!device.screenLockOn) return "Sin bloqueo de pantalla";
  return null;
}

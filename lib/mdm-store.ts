import { prisma } from "@/lib/prisma";
import { hashSecret } from "@/lib/mdm";

export function getMdmConfig() {
  return prisma.mdmConfig.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });
}

/** The enrolled phone behind a bearer token, or null. */
export async function findMdmDeviceByToken(request: Request) {
  const [scheme, token] = (request.headers.get("authorization") ?? "").split(" ");
  if (scheme !== "Bearer" || !token) return null;
  const device = await prisma.mdmDevice.findUnique({
    where: { tokenHash: hashSecret(token) },
    include: { messenger: { select: { nombre: true, activo: true, tipo: true } } },
  });
  return device && (device.status === "MANAGED" || device.status === "RELEASING") ? device : null;
}

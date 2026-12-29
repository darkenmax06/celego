import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/api-session";
import { writeAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/prisma";

const schema = z
  .object({
    workStartMinutes: z.number().int().min(0).max(1439),
    workEndMinutes: z.number().int().min(1).max(1440),
    workDays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .transform((days) => [...new Set(days)].sort()),
  })
  .refine((value) => value.workStartMinutes < value.workEndMinutes);

export async function PATCH(request: Request) {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Elige al menos un día y una hora de fin posterior a la de inicio" },
      { status: 400 },
    );
  }

  const config = await prisma.$transaction(async (tx) => {
    const saved = await tx.mdmConfig.upsert({
      where: { id: "default" },
      update: parsed.data,
      create: { id: "default", ...parsed.data },
    });
    await writeAuditEvent(
      {
        entity: "MDM_CONFIG",
        entityId: "default",
        action: "UPDATE",
        userId: auth.session.user.id,
        actorEmail: auth.session.user.email,
        details: parsed.data,
        request,
      },
      tx,
    );
    return saved;
  });
  return NextResponse.json({ config });
}

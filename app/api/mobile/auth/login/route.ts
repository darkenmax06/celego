import { compare } from "bcryptjs";
import { NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createMobileToken } from "@/lib/mobile-auth";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/login-throttle";
import { messengerAppDenial } from "@/lib/mobile-session";
import { tryWriteAuditEvent } from "@/lib/audit";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  messengerId: z.string().cuid().optional(),
});

export async function POST(request: Request) {
  const parsed = loginSchema.safeParse(await request.json());
  if (!parsed.success) {
    await tryWriteAuditEvent({
      entity: "AUTH_MOBILE",
      entityId: "credentials",
      action: "LOGIN",
      result: "FAILURE",
      details: { reason: "INVALID_PAYLOAD" },
      request,
    });
    return NextResponse.json({ error: "Payload invalido" }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  if (isLoginBlocked(request, email)) {
    return NextResponse.json({ error: "Demasiados intentos. Espera 15 minutos." }, { status: 429 });
  }
  const user = await prisma.user.findUnique({
    where: { email },
    include: { messenger: { select: { id: true, activo: true, tipo: true } } },
  });
  if (!user || !user.active) {
    recordLoginFailure(request, email);
    await tryWriteAuditEvent({
      entity: "AUTH_MOBILE",
      entityId: user?.id ?? "unknown",
      action: "LOGIN",
      result: "FAILURE",
      actorEmail: email,
      targetUserId: user?.id,
      details: { reason: user ? "INACTIVE_USER" : "USER_NOT_FOUND" },
      request,
    });
    return NextResponse.json({ error: "Credenciales invalidas" }, { status: 401 });
  }

  const isValid = await compare(parsed.data.password, user.passwordHash);
  if (!isValid) {
    recordLoginFailure(request, email);
    await tryWriteAuditEvent({
      entity: "AUTH_MOBILE",
      entityId: user.id,
      action: "LOGIN",
      result: "FAILURE",
      actorEmail: email,
      targetUserId: user.id,
      details: { reason: "INVALID_PASSWORD" },
      request,
    });
    return NextResponse.json({ error: "Credenciales invalidas" }, { status: 401 });
  }

  clearLoginFailures(request, email);

  if (
    user.role !== UserRole.MENSAJERO &&
    user.role !== UserRole.OPERADOR &&
    user.role !== UserRole.ADMIN
  ) {
    return NextResponse.json({ error: "Rol no habilitado para app mobile" }, { status: 403 });
  }

  // Only ADMIN/OPERADOR may choose a messenger; a MENSAJERO is its linked one.
  let messengerId: string | null = parsed.data.messengerId ?? null;
  if (user.role === UserRole.MENSAJERO) {
    const denial = messengerAppDenial(user.messenger);
    if (denial) {
      await tryWriteAuditEvent({
        entity: "AUTH_MOBILE",
        entityId: user.id,
        action: "LOGIN",
        result: "FAILURE",
        actorEmail: email,
        targetUserId: user.id,
        details: { reason: denial.error },
        request,
      });
      return NextResponse.json({ error: denial.error }, { status: denial.status });
    }
    messengerId = user.messenger?.id ?? null;
  }

  const token = createMobileToken({
    uid: user.id,
    role: user.role,
    email: user.email,
    name: user.name,
    messengerId,
  });

  await tryWriteAuditEvent({
    entity: "AUTH_MOBILE",
    entityId: user.id,
    action: "LOGIN",
    userId: user.id,
    actorEmail: email,
    targetUserId: user.id,
    details: { messengerId },
    request,
  });

  return NextResponse.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      messengerId,
    },
    expiresInSeconds: 60 * 60 * 24 * 15,
  });
}

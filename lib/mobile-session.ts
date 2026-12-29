import { NextRequest, NextResponse } from "next/server";
import { type MessengerType, type UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { verifyMobileToken } from "@/lib/mobile-auth";
import { MESSENGER_ARCHIVED_MESSAGE } from "@/lib/messenger-lifecycle";

type MobileSessionUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  messengerId: string | null;
};

/**
 * Why a MENSAJERO user may not use the delivery app, or null when it may.
 * An unclassified messenger (`tipo` null) keeps access.
 */
export function messengerAppDenial(
  messenger: { activo: boolean; tipo: MessengerType | null } | null,
): { error: string; status: 401 | 403 } | null {
  if (!messenger) {
    return { error: "Tu usuario no tiene un mensajero vinculado. Contacta al administrador.", status: 403 };
  }
  if (!messenger.activo) return { error: MESSENGER_ARCHIVED_MESSAGE, status: 401 };
  if (messenger.tipo === "FIJO_SIN_ENTREGAS") {
    return { error: "Este mensajero no realiza entregas y no usa la app", status: 403 };
  }
  return null;
}

function getBearerToken(request: NextRequest) {
  const authHeader = request.headers.get("authorization") ?? "";
  const [scheme, token] = authHeader.split(" ");
  if (scheme !== "Bearer" || !token) return null;
  return token.trim();
}

export async function requireMobileSession(request: NextRequest, roles?: UserRole[]) {
  const token = getBearerToken(request);
  if (!token) {
    return { error: NextResponse.json({ error: "No autenticado (token requerido)" }, { status: 401 }) } as const;
  }

  const payload = verifyMobileToken(token);
  if (!payload) {
    return { error: NextResponse.json({ error: "Token invalido o expirado" }, { status: 401 }) } as const;
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.uid },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      active: true,
      messenger: { select: { id: true, activo: true, tipo: true } },
    },
  });
  if (!user || !user.active) {
    return { error: NextResponse.json({ error: "Usuario no activo" }, { status: 401 }) } as const;
  }
  // The current role decides: the one in the token may be up to 15 days old.
  if (roles && !roles.includes(user.role)) {
    return { error: NextResponse.json({ error: "Sin permisos" }, { status: 403 }) } as const;
  }
  // A MENSAJERO is always its linked messenger, whatever the token says;
  // ADMIN/OPERADOR tokens may carry any messengerId.
  const isMessenger = user.role === "MENSAJERO";
  const denial = isMessenger ? messengerAppDenial(user.messenger) : null;
  if (denial) {
    return { error: NextResponse.json({ error: denial.error }, { status: denial.status }) } as const;
  }

  const sessionUser: MobileSessionUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    messengerId: (isMessenger ? user.messenger?.id : payload.messengerId) ?? null,
  };

  return { session: { user: sessionUser } } as const;
}

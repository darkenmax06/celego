import { type Card, CardStatus, MobileDeviceStatus, Prisma, UserRole } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { applyCardTransition } from "@/lib/card-transition";
import { deletePhotos, readJpeg, storePhoto } from "@/lib/delivery-proof";
import { applyItemOutcome } from "@/lib/item-outcome-service";
import { emitTransitionObservations } from "@/lib/card-transition-observer";
import { isMobileOpenCardStatus } from "@/lib/mobile-authorization";
import { requireMobileSession } from "@/lib/mobile-session";
import { prisma } from "@/lib/prisma";
import { ACTIVE_ROUTE_STATUSES } from "@/lib/route-reassignment";

const MAX_BODY_BYTES = 17 * 1024 * 1024;

const schema = z.object({
  id: z.string().uuid(),
  cardId: z.string().cuid(),
  deviceId: z.string().min(6).max(96),
  capturedAt: z.coerce.date(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  accuracy: z.coerce.number().min(0).optional(),
});

/** Closes the card as a digital delivery, so the next Bizcochito includes it. Through its route when it has one. */
async function markDelivered(tx: Prisma.TransactionClient, card: Card, messengerId: string, byUserId: string) {
  const deliveredWithoutContract = card.hasContract && !card.contractImageAt;
  const item = await tx.routeItem.findFirst({
    where: { cardId: card.id, checkedAt: null, route: { messengerId, status: { in: [...ACTIVE_ROUTE_STATUSES] } } },
    orderBy: { route: { createdAt: "desc" } },
    select: { id: true },
  });
  if (item) {
    const outcome = await applyItemOutcome({
      tx,
      domain: "ROUTE",
      itemId: item.id,
      result: "ACUSE_RECIBIDO",
      comentario: "Entrega con fotos desde la app",
      byUserId,
      deliveredWithoutContract,
      digitalDelivery: true,
    });
    return outcome.observation;
  }
  await applyCardTransition({
    tx,
    card,
    nextStatus: deliveredWithoutContract ? CardStatus.ENTREGA_DIGITAL_SIN_CONTRATO : CardStatus.ENTREGA_DIGITAL,
    byUserId,
    note: `Entrega con fotos desde la app${deliveredWithoutContract ? " (sin contrato)" : ""}`,
  });
  return null;
}

/** Receives a delivery made in the street: both photos and the place, in one request. */
export async function POST(request: NextRequest) {
  const auth = await requireMobileSession(request, [UserRole.MENSAJERO]);
  if ("error" in auth) return auth.error;
  const { id: userId, messengerId } = auth.session.user;
  if (!messengerId) return NextResponse.json({ error: "Mensajero requerido" }, { status: 403 });

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Las fotos pesan demasiado" }, { status: 413 });
  }
  const form = await request.formData().catch(() => null);
  const parsed = schema.safeParse(form ? Object.fromEntries([...form].filter(([, value]) => typeof value === "string")) : null);
  if (!form || !parsed.success) return NextResponse.json({ error: "Payload invalido" }, { status: 400 });
  const { id, cardId, deviceId, ...delivery } = parsed.data;

  const [existing, device, card] = await Promise.all([
    prisma.deliveryProof.findUnique({ where: { id }, select: { messengerId: true, cardId: true } }),
    prisma.mobileDevice.findUnique({ where: { deviceId }, select: { id: true, status: true, messengerId: true } }),
    prisma.card.findUnique({ where: { id: cardId } }),
  ]);
  if (existing) {
    // The phone missed the first answer.
    return existing.messengerId === messengerId && existing.cardId === cardId
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ error: "Entrega duplicada" }, { status: 409 });
  }
  if (!device || device.status !== MobileDeviceStatus.ACTIVE || device.messengerId !== messengerId) {
    return NextResponse.json({ error: "Dispositivo no activo para este mensajero" }, { status: 403 });
  }
  // The office may have moved the card while the phone had no signal: the photos are still kept.
  if (!card || (card.currentMessengerId !== messengerId && card.lastAssignedMessengerId !== messengerId)) {
    return NextResponse.json({ error: "La tarjeta no está asignada a este mensajero" }, { status: 403 });
  }

  const [receipt, idPhoto] = await Promise.all([readJpeg(form.get("receipt")), readJpeg(form.get("idPhoto"))]);
  if (!receipt || !idPhoto) {
    return NextResponse.json({ error: "Se requieren las dos fotos en JPEG, de hasta 8 MB" }, { status: 400 });
  }

  const now = new Date();
  const stored: string[] = [];
  try {
    stored.push(await storePhoto(receipt, now));
    stored.push(await storePhoto(idPhoto, now));
    const result = await prisma.$transaction(async (tx) => {
      // Locked, so the office cannot change the card between this read and the write.
      await tx.$queryRaw`SELECT id FROM "Card" WHERE id = ${cardId} FOR UPDATE`;
      const current = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      await tx.deliveryProof.create({
        data: {
          id,
          cardId,
          messengerId,
          mobileDeviceId: device.id,
          ...delivery,
          // A phone with a wrong clock cannot deliver in the future.
          capturedAt: delivery.capturedAt > now ? now : delivery.capturedAt,
          receiptPath: stored[0],
          idPath: stored[1],
        },
      });
      const applied = current.currentMessengerId === messengerId && isMobileOpenCardStatus(current.status);
      if (!applied) {
        await tx.cardStatusLog.create({
          data: {
            cardId,
            fromStatus: current.status,
            toStatus: current.status,
            note: "Fotos de entrega recibidas desde la app; el estado no cambió porque la tarjeta ya no estaba abierta para ese mensajero",
            byUserId: userId,
          },
        });
        return { applied, observation: null };
      }
      return { applied, observation: await markDelivered(tx, current, messengerId, userId) };
    });
    await emitTransitionObservations([result.observation]).catch((error) =>
      console.error("No se pudieron emitir observaciones de CardTransitionPolicy", error),
    );
    return NextResponse.json({ ok: true, applied: result.applied }, { status: 201 });
  } catch (error) {
    await deletePhotos(stored);
    // The same delivery arrived twice at once and the other request won.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ ok: true });
    }
    throw error;
  }
}

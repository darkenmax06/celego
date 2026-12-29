import { NextRequest, NextResponse } from "next/server";
import { MessengerServiceType, MessengerType, Prisma } from "@prisma/client";
import { z } from "zod";
import { requireApiSession } from "@/lib/api-session";
import { buildListEnvelope, compile } from "@/lib/list-query";
import { mensajerosListQuery } from "@/lib/list-query/descriptors/mensajeros";
import { deleteMessenger } from "@/lib/messenger-lifecycle";
import { prisma } from "@/lib/prisma";

const rateSchema = z.object({
  serviceType: z.nativeEnum(MessengerServiceType),
  amountCents: z.number().int().min(0),
});

/** Optional profile text: trimmed, and an empty value clears the field (null). */
const optionalText = z
  .string()
  .trim()
  .max(120)
  .nullish()
  .transform((value) => (value === undefined ? undefined : value || null));

const createSchema = z.object({
  nombre: z.string().trim().min(2).max(120),
  telefono: optionalText,
  zonaPrincipal: optionalText,
  provinciaTrabajo: optionalText,
  tipo: z.nativeEnum(MessengerType).nullish(),
  rates: z.array(rateSchema).default([]),
});

// `activo` is intentionally absent: zod strips it, so the lifecycle only changes
// through the audited `/api/mensajeros/estado` endpoint.
const updateSchema = createSchema.extend({
  id: z.string().cuid(),
});

export async function GET(request: NextRequest) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR", "FACTURACION"]);
  if ("error" in auth) return auth.error;

  const id = request.nextUrl.searchParams.get("id");

  if (id) {
    const messenger = await prisma.messenger.findUnique({
      where: { id },
      include: {
        serviceRates: true,
        dailyRecords: { orderBy: { fecha: "desc" }, take: 30 },
        reports: { orderBy: { generatedAt: "desc" }, take: 20 },
      },
    });

    if (!messenger) {
      return NextResponse.json({ error: "Mensajero no encontrado" }, { status: 404 });
    }

    return NextResponse.json({ messenger });
  }

  // DUAL MODE, load bearing: `allowUnpaginated` reports true only when BOTH
  // `page` and `pageSize` are absent, and that branch answers with `{ messengers }`
  // and NO `pagination` key at all. rutas-client, redaccion and the card pickers
  // depend on that exact shape, so the absence check must happen before any
  // clamping — which is precisely what `compile()` does with those raw params.
  const query = compile(mensajerosListQuery, request.nextUrl.searchParams);
  // `onlyArchived=1` is route-level (the descriptor has no falsy-only boolean)
  // and wins over `onlyActive=1`.
  const where: Prisma.MessengerWhereInput =
    request.nextUrl.searchParams.get("onlyArchived") === "1"
      ? { ...query.where, activo: false }
      : query.where;

  if (query.unpaginated) {
    const messengers = await prisma.messenger.findMany({
      where,
      include: { serviceRates: true },
      orderBy: query.orderBy,
    });
    return NextResponse.json({ messengers });
  }

  const [messengers, total] = await Promise.all([
    prisma.messenger.findMany({
      where,
      include: { serviceRates: true },
      orderBy: query.orderBy,
      skip: query.skip,
      take: query.take,
    }),
    prisma.messenger.count({ where }),
  ]);

  return NextResponse.json({
    messengers,
    pagination: buildListEnvelope({ page: query.page, pageSize: query.pageSize, total }),
  });
}

export async function POST(request: Request) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;

  const parsed = createSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Payload invalido" }, { status: 400 });
  }

  const messenger = await prisma.messenger.create({
    data: {
      nombre: parsed.data.nombre,
      telefono: parsed.data.telefono,
      zonaPrincipal: parsed.data.zonaPrincipal,
      provinciaTrabajo: parsed.data.provinciaTrabajo,
      tipo: parsed.data.tipo,
      serviceRates: {
        create: parsed.data.rates,
      },
    },
    include: { serviceRates: true },
  });

  return NextResponse.json({ messenger }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireApiSession(["ADMIN", "OPERADOR"]);
  if ("error" in auth) return auth.error;

  const parsed = updateSchema.safeParse(await request.json());
  if (!parsed.success) {
    const nameIssue = parsed.error.issues.some((issue) => issue.path[0] === "nombre");
    return NextResponse.json(
      { error: nameIssue ? "El nombre debe tener al menos 2 caracteres" : "Payload invalido" },
      { status: 400 },
    );
  }

  const messenger = await prisma.messenger.update({
    where: { id: parsed.data.id },
    data: {
      nombre: parsed.data.nombre,
      telefono: parsed.data.telefono,
      zonaPrincipal: parsed.data.zonaPrincipal,
      provinciaTrabajo: parsed.data.provinciaTrabajo,
      tipo: parsed.data.tipo,
    },
  });

  await prisma.messengerServiceRate.deleteMany({ where: { messengerId: messenger.id } });
  if (parsed.data.rates.length) {
    await prisma.messengerServiceRate.createMany({
      data: parsed.data.rates.map((rate) => ({ ...rate, messengerId: messenger.id })),
    });
  }

  const full = await prisma.messenger.findUnique({
    where: { id: messenger.id },
    include: { serviceRates: true },
  });

  return NextResponse.json({ messenger: full });
}

export async function DELETE(request: Request) {
  const auth = await requireApiSession(["ADMIN"]);
  if ("error" in auth) return auth.error;

  const { id } = (await request.json()) as { id?: string };
  if (!id) {
    return NextResponse.json({ error: "id requerido" }, { status: 400 });
  }

  const result = await deleteMessenger(
    id,
    { id: auth.session.user.id, email: auth.session.user.email },
    request,
  );
  if (result.status === "not_found") {
    return NextResponse.json({ error: "Mensajero no encontrado" }, { status: 404 });
  }
  if (result.status === "history") {
    const detail = Object.entries(result.counts)
      .map(([relation, count]) => `${relation}: ${count}`)
      .join(", ");
    return NextResponse.json(
      {
        error: `No se puede eliminar: tiene historial${detail ? ` (${detail})` : ""}. Use Archivar en su lugar.`,
        code: "TIENE_HISTORIAL",
        counts: result.counts,
      },
      { status: 409 },
    );
  }
  if (result.status === "concurrent") {
    return NextResponse.json(
      { error: "Otra operacion esta en curso para este mensajero. Intente de nuevo.", code: "CONFLICTO_CONCURRENTE" },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}

import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionalPrismaMock } from "../golden/helpers/mock-route";
import { firstCallArg, readJson } from "../golden/helpers/mock-route";

vi.mock("@/lib/prisma", async () => {
  const { createTransactionalPrismaMock } = await import("../golden/helpers/mock-route");
  return { prisma: createTransactionalPrismaMock() };
});
vi.mock("@/lib/api-session", () => ({
  requireApiSession: vi.fn(async () => ({ session: { user: { id: "admin-1", role: "ADMIN" } } })),
}));
import { prisma as prismaImport } from "@/lib/prisma";
import { PATCH } from "@/app/api/config/usuarios/route";

const prisma = prismaImport as unknown as TransactionalPrismaMock;
const USER = "cuser000000001";
const MESSENGER = "cmessenger00001";
const patch = (body: object) =>
  PATCH(new Request("http://localhost/api/config/usuarios", { method: "PATCH", body: JSON.stringify({ id: USER, ...body }) }));
const written = () => firstCallArg(prisma.user.update).data as Record<string, unknown>;

beforeEach(() => {
  prisma.__reset();
  prisma.__seed("user", { id: USER, name: "Ana", email: "a@x.com", role: "MENSAJERO", active: true });
});

describe("PATCH /api/config/usuarios messenger link", () => {
  it("links a MENSAJERO and leaves the link alone when it is not sent", async () => {
    await patch({ messengerId: MESSENGER });
    expect(written().messengerId).toBe(MESSENGER);
    vi.mocked(prisma.user.update).mockClear();
    await patch({ password: "nueva-clave" });
    expect("messengerId" in written()).toBe(false);
  });

  it("clears the link when the role changes", async () => {
    await patch({ role: "OPERADOR", messengerId: MESSENGER });
    expect(written().messengerId).toBeNull();
  });

  it("explains that the messenger already has a user", async () => {
    vi.mocked(prisma.user.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "6",
        meta: { target: ["messengerId"] },
      }),
    );
    const response = await patch({ messengerId: MESSENGER });
    expect(response?.status).toBe(409);
    expect((await readJson(response)).error).toContain("vinculado a otro usuario");
  });
});

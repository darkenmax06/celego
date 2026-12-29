import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Messengers work through /api/mobile, which checks what belongs to them. On the
 * web they only open the dashboard, so no other route may name their role.
 */
const ALLOWED = [
  "app/api/config/plantilla-comunicacion/route.ts",
  "app/api/dashboard/summary/route.ts",
  "app/api/operativo/urgencias/route.ts",
  "app/api/user-preferences/filters/[id]/route.ts",
  "app/api/user-preferences/filters/route.ts",
  "app/api/user-preferences/tables/[tableKey]/route.ts",
  "app/api/user-preferences/views/route.ts",
];

it("keeps messengers out of the web API", () => {
  const files = (readdirSync("app/api", { recursive: true }) as string[])
    .map((file) => join("app/api", file).replaceAll("\\", "/"))
    .filter((file) => file.endsWith("route.ts") && !file.startsWith("app/api/mobile/"));
  const naming = files.filter((file) => readFileSync(file, "utf8").includes('"MENSAJERO"'));
  expect(naming.sort()).toEqual(ALLOWED);
  expect(readFileSync("lib/list-query/security.ts", "utf8")).not.toContain('"MENSAJERO"');
});

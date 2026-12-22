import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

/** Every body cell must sit under its own header, whatever columns are visible. */
let setView: ((view: string) => void) | null = null;

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => navigation,
  usePathname: () => "/",
}));
vi.mock("@/lib/use-workflow-draft", () => ({ useWorkflowDraft: () => ({}) }));
vi.mock("@/components/ui/workflow-status-bar", () => ({ WorkflowStatusBar: () => null }));
vi.mock("@/components/filters/filter-bar", () => ({
  groupByLevelLabel: (token: string) => token,
  FilterBar: (props: { onViewChange: (view: string) => void }) => {
    setView = props.onViewChange;
    return null;
  },
}));

import RastreoMasivoClient from "@/app/(protected)/rastreo-masivo/rastreo-masivo-client";
import SlaVencidasClient from "@/app/(protected)/sla-vencidas/sla-vencidas-client";

const ROW = {
  id: "card-1",
  tc: "TC-1",
  nombre: "Cliente Test",
  cedula: "CED-1",
  status: "EN_RUTA",
  contactoEstado: "NO_CONTACTADA",
  provincia: "SANTIAGO",
  zona: "Norte",
  mensajero: "Mensajero X",
  mensajeroId: "m-1",
  direccion: "Calle 1",
  telefonos: "8090000000",
  adicional: false,
  adicionalNumero: 0,
  diasVencidos: 4,
  slaDueDate: null,
  dispatchDate: null,
  matchedBy: [],
};

beforeEach(() => {
  window.localStorage.clear();
  setView = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        url.startsWith("/api/card-groups")
          ? { groups: [] }
          : { rows: [ROW], total: 1, totalTokens: 1, matches: 1, provincias: [] },
    })),
  );
});

function cellByHeader() {
  const [header, row] = Array.from(document.querySelectorAll("table tr"));
  const labels = Array.from(header.children, (cell) => cell.textContent?.trim() ?? "");
  const values = Array.from(row.children, (cell) => cell.textContent?.trim() ?? "");
  expect(values).toHaveLength(labels.length);
  return Object.fromEntries(labels.map((label, index) => [label, values[index]]));
}

it("aligns SLA vencidas cells with their headers", async () => {
  render(<SlaVencidasClient role="ADMIN" />);
  await waitFor(() => expect(setView).not.toBeNull());
  act(() => setView!("list"));
  await waitFor(() => expect(screen.getByText("TC-1")).toBeTruthy());

  expect(cellByHeader()).toMatchObject({
    "Gestión Contacto": expect.stringContaining("No contactada"),
    Mensajero: "Mensajero X",
    Vencida: "4 día(s)",
    Dirección: "Calle 1",
  });
});

it("aligns rastreo masivo cells when columns were re-enabled out of order", async () => {
  window.localStorage.setItem(
    "celego:workspace:v1:rastreo-masivo:visible-columns",
    JSON.stringify({ version: 1, value: ["mensajero", "tc", "provincia", "nombre"] }),
  );
  render(<RastreoMasivoClient />);
  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "TC-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Rastrear" }));
  await waitFor(() => expect(document.querySelector("tbody tr")).toBeTruthy());

  expect(cellByHeader()).toMatchObject({
    TC: "TC-1",
    Nombre: "Cliente Test",
    Provincia: "SANTIAGO",
    Mensajero: "Mensajero X",
  });
});

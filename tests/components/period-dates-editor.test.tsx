import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PeriodDatesEditor } from "@/components/mensajeros/period-dates-editor";

const period = { id: "p1", label: "Quincena 1", fromDate: "2026-10-01T00:00:00.000Z", toDate: "2026-10-15T00:00:00.000Z" };

it("does not open while the period is locked", () => {
  render(<PeriodDatesEditor period={period} locked onSaved={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Editar fechas" })).toBeDisabled();
});

it("shows the server error, then saves the new dates", async () => {
  const onSaved = vi.fn();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Se cruza con otro periodo" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  render(<PeriodDatesEditor period={period} locked={false} onSaved={onSaved} />);

  fireEvent.click(screen.getByRole("button", { name: "Editar fechas" }));
  expect(screen.getByLabelText("Desde de Quincena 1")).toHaveValue("2026-10-01");
  fireEvent.change(screen.getByLabelText("Hasta de Quincena 1"), { target: { value: "2026-10-17" } });
  fireEvent.click(screen.getByRole("button", { name: "Guardar fechas" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Se cruza con otro periodo");
  expect(onSaved).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Guardar fechas" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: "UPDATE_DATES", periodId: "p1", from: "2026-10-01", to: "2026-10-17" });
});

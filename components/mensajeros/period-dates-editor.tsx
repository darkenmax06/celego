"use client";

import { useState } from "react";

type Props = {
  period: { id: string; label: string; fromDate: string; toDate: string };
  /** The period is still locked for someone: its dates cannot move. */
  locked: boolean;
  onSaved: () => void | Promise<void>;
};

/** Changes the from/to days of a cut period that is not locked. */
export function PeriodDatesEditor({ period, locked, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/mensajeros/periodos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "UPDATE_DATES", periodId: period.id, from, to }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? "No se pudieron cambiar las fechas");
        return;
      }
      setOpen(false);
      await onSaved();
    } catch {
      setError("No se pudieron cambiar las fechas");
    } finally {
      setBusy(false);
    }
  }

  if (!open || locked) {
    return (
      <button
        onClick={() => {
          setFrom(period.fromDate.slice(0, 10));
          setTo(period.toDate.slice(0, 10));
          setError("");
          setOpen(true);
        }}
        disabled={locked}
        title={locked ? "Desbloquee el periodo para cambiar sus fechas" : undefined}
        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50"
      >
        Editar fechas
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input type="date" aria-label={`Desde de ${period.label}`} value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      <input type="date" aria-label={`Hasta de ${period.label}`} value={to} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      <button onClick={() => void save()} disabled={busy || !from || !to} className="rounded-lg bg-[#0f2544] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
        Guardar fechas
      </button>
      <button onClick={() => setOpen(false)} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">
        Cancelar
      </button>
      {error ? (
        <p role="alert" className="w-full text-xs font-semibold text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type { MdmCommand, MdmDeviceStatus } from "@prisma/client";
import toast from "react-hot-toast";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel } from "@/components/ui/panel";
import { copyTextToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

type Option = { id: string; nombre: string };
type InstalledApp = { package: string; label: string };
export type MdmPosition = { capturedAt: string; latitude: number; longitude: number; accuracy: number | null };
export type MdmDeviceRow = {
  id: string;
  label: string | null;
  status: MdmDeviceStatus;
  messengerId: string;
  messenger: Option & { activo: boolean };
  enrollExpiresAt: string | null;
  kioskEnabled: boolean;
  restrictApps: boolean;
  allowedApps: string[];
  allowDebugging: boolean;
  allowAccounts: boolean;
  pendingCommand: MdmCommand | null;
  modelName: string | null;
  osVersion: string | null;
  appVersion: string | null;
  lastSyncAt: string | null;
  lastPosition: MdmPosition | null;
  policyActive: boolean;
  kioskActive: boolean;
  locationOn: boolean;
  mobileDataOn: boolean;
  screenLockOn: boolean;
  battery: number | null;
  installedApps: InstalledApp[] | null;
  blockedApps: string[];
  problem: string | null;
};
type Config = { workStartMinutes: number; workEndMinutes: number; workDays: number[] };
export type MdmPayload = { devices: MdmDeviceRow[]; messengers: Option[]; config: Config };
type Action = "NEW_CODE" | "LOCK" | "WIPE" | "CANCEL_COMMAND" | "RELEASE" | "CANCEL_RELEASE" | "MARK_RELEASED";

const URL_DEVICES = "/api/admin/mdm-devices";
const REFRESH_MS = 30_000;
const STATUS: Record<MdmDeviceStatus, { label: string; className: string }> = {
  DRAFT: { label: "Sin enrolar", className: "border-amber-200 bg-amber-50 text-amber-700" },
  MANAGED: { label: "Gestionado", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  RELEASING: { label: "Liberando", className: "border-sky-200 bg-sky-50 text-sky-700" },
  RELEASED: { label: "Liberado", className: "border-slate-300 bg-slate-100 text-slate-600" },
};
const COMMAND_LABEL: Record<MdmCommand, string> = { LOCK: "bloquear pantalla", WIPE: "borrar teléfono" };
const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const CONFIRM: Partial<Record<Action, { title: string; message: string; label: string }>> = {
  WIPE: {
    title: "¿Borrar el teléfono?",
    message:
      "Se borra todo lo que tiene el teléfono en su próximo contacto. No se puede deshacer y habrá que enrolarlo de nuevo. La orden se repite mientras el teléfono siga reportando.",
    label: "Borrar teléfono",
  },
  RELEASE: {
    title: "¿Liberar el teléfono?",
    message: "En su próximo contacto se quitan todas las restricciones y deja de reportar su ubicación.",
    label: "Liberar",
  },
  MARK_RELEASED: {
    title: "¿Marcar como liberado?",
    message:
      "Úsalo si viste que el teléfono se borró, o si se perdió o se dañó. Celego deja de aceptar sus reportes; si no se borró, las restricciones siguen en el teléfono.",
    label: "Marcar como liberado",
  },
};
const INPUT = "w-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
const SECONDARY =
  "rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const DANGER =
  "rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50";
const PRIMARY = "rounded-lg bg-[#0f2544] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";

function formatDateTime(value: string | null) {
  if (!value) return "Nunca";
  return new Intl.DateTimeFormat("es-DO", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function send(url: string, method: "POST" | "PATCH", body: object) {
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (res.ok) return json as { code?: string };
    toast.error(json?.error ?? "No se pudo guardar");
  } catch {
    toast.error("Sin conexión con Celego");
  }
  return null;
}

export default function MdmClient() {
  const [data, setData] = useState<MdmPayload | null>(null);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(URL_DEVICES, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setData(json);
      setError("");
    } catch (cause) {
      setError((cause instanceof Error && cause.message) || "No se pudo cargar la flota");
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!data) {
    return (
      <Panel>
        <p role="status" className={cn("text-sm", error ? "text-rose-700" : "text-slate-500")}>
          {error || "Cargando teléfonos..."}
        </p>
        {error ? (
          <button type="button" onClick={() => void load()} className={cn(SECONDARY, "mt-3")}>
            Reintentar
          </button>
        ) : null}
      </Panel>
    );
  }

  const selected = data.devices.find((device) => device.id === selectedId) ?? null;
  const taken = new Set(data.devices.filter((d) => d.status !== "RELEASED").map((d) => d.messengerId));

  return (
    <div className="space-y-5">
      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}. Los datos pueden estar desactualizados.
        </p>
      ) : null}
      <Panel title="Teléfonos" subtitle="Cada teléfono de la empresa pertenece a un mensajero fijo.">
        <div className="overflow-x-auto rounded-2xl border border-slate-200" role="region" aria-label="Teléfonos gestionados" tabIndex={0}>
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Mensajero</th>
                <th className="px-4 py-3">Estado</th>
                <th className="px-4 py-3">Último contacto</th>
                <th className="px-4 py-3">Última ubicación</th>
                <th className="px-4 py-3">Control</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {data.devices.map((device) => (
                <tr key={device.id} className="align-top">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-950">{device.messenger.nombre}</p>
                    <p className="text-xs text-slate-500">
                      {[device.label, device.modelName].filter(Boolean).join(" · ") || "Sin etiqueta"}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <span className={cn("rounded-full border px-3 py-1 text-xs font-semibold", STATUS[device.status].className)}>
                      {STATUS[device.status].label}
                    </span>
                    {device.problem ? (
                      <p className="mt-2 text-xs font-semibold text-rose-700">⚠ {device.problem}</p>
                    ) : null}
                    {device.pendingCommand ? (
                      <p className="mt-2 text-xs text-slate-500">Pendiente: {COMMAND_LABEL[device.pendingCommand]}</p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {formatDateTime(device.lastSyncAt)}
                    {device.battery !== null ? <p className="text-xs text-slate-500">Batería {device.battery}%</p> : null}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{formatDateTime(device.lastPosition?.capturedAt ?? null)}</td>
                  <td className="px-4 py-3 text-slate-600">
                    <p>Kiosko: {device.kioskEnabled ? "sí" : "no"}</p>
                    <p>Apps: {device.restrictApps || device.kioskEnabled ? "solo permitidas" : "sin límite"}</p>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button type="button" onClick={() => setSelectedId(device.id)} className={SECONDARY}>
                      Gestionar
                    </button>
                  </td>
                </tr>
              ))}
              {!data.devices.length ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    Todavía no hay teléfonos. Agrega el primero abajo.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Panel>
      <div className="grid gap-5 xl:grid-cols-2">
        <NewDevice messengers={data.messengers.filter((item) => !taken.has(item.id))} onCreated={load} />
        <WorkHours config={data.config} onSaved={load} />
      </div>
      {selected ? (
        <DeviceModal
          key={selected.id}
          device={selected}
          messengers={data.messengers.filter((item) => !taken.has(item.id))}
          onClose={() => setSelectedId(null)}
          onChanged={load}
        />
      ) : null}
    </div>
  );
}

function NewDevice({ messengers, onCreated }: { messengers: Option[]; onCreated: () => Promise<void> }) {
  const [messengerId, setMessengerId] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    if (await send(URL_DEVICES, "POST", { messengerId, label })) {
      toast.success("Teléfono agregado. Ábrelo para generar su código.");
      setMessengerId("");
      setLabel("");
      await onCreated();
    }
    setBusy(false);
  }

  return (
    <Panel title="Agregar teléfono" subtitle="Solo aparecen mensajeros fijos que aún no tienen teléfono.">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="min-w-[180px] flex-1 text-xs font-semibold text-slate-600">
          Mensajero
          <select required value={messengerId} onChange={(event) => setMessengerId(event.target.value)} className={cn(INPUT, "mt-1")}>
            <option value="">{messengers.length ? "Elige un mensajero" : "No hay mensajeros fijos disponibles"}</option>
            {messengers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.nombre}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[140px] flex-1 text-xs font-semibold text-slate-600">
          Etiqueta (opcional)
          <input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} className={cn(INPUT, "mt-1")} />
        </label>
        <button type="submit" disabled={busy || !messengerId} className={PRIMARY}>
          Agregar
        </button>
      </form>
    </Panel>
  );
}

const toTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

function WorkHours({ config, onSaved }: { config: Config; onSaved: () => Promise<void> }) {
  // 24:00 is valid in the API but not in a time input.
  const [start, setStart] = useState(toTime(config.workStartMinutes));
  const [end, setEnd] = useState(toTime(Math.min(config.workEndMinutes, 1439)));
  const [days, setDays] = useState(config.workDays);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const saved = await send(`${URL_DEVICES}/config`, "PATCH", {
      workStartMinutes: toMinutes(start),
      workEndMinutes: toMinutes(end),
      workDays: days,
    });
    if (saved) {
      toast.success("Horario guardado");
      await onSaved();
    }
    setBusy(false);
  }

  return (
    <Panel title="Horario de rastreo" subtitle="Fuera de este horario no se guarda ninguna ubicación. El historial dura 90 días.">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-slate-600">
          Desde
          <input type="time" required value={start} onChange={(event) => setStart(event.target.value)} className={cn(INPUT, "mt-1")} />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          Hasta
          <input type="time" required value={end} onChange={(event) => setEnd(event.target.value)} className={cn(INPUT, "mt-1")} />
        </label>
        <fieldset className="flex flex-wrap gap-3 pb-2 text-xs text-slate-700">
          <legend className="sr-only">Días de rastreo</legend>
          {DAYS.map((name, day) => (
            <label key={name} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={days.includes(day)}
                onChange={() => setDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]))}
              />
              {name}
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={busy} className={PRIMARY}>
          Guardar
        </button>
      </form>
    </Panel>
  );
}

function DeviceModal({
  device,
  messengers,
  onClose,
  onChanged,
}: {
  device: MdmDeviceRow;
  messengers: Option[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    label: device.label ?? "",
    messengerId: device.messengerId,
    kioskEnabled: device.kioskEnabled,
    restrictApps: device.restrictApps,
    allowedApps: device.allowedApps,
    allowDebugging: device.allowDebugging,
    allowAccounts: device.allowAccounts,
  });
  const [newApp, setNewApp] = useState("");
  const [code, setCode] = useState("");
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);

  // The full-screen dialog also closes with Escape, unless a confirmation is on top.
  useEffect(() => {
    if (confirm) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, onClose]);

  const labels = new Map((device.installedApps ?? []).map((app) => [app.package, app.label]));
  const apps = [...new Set([...labels.keys(), ...form.allowedApps])].sort((a, b) =>
    (labels.get(a) ?? a).localeCompare(labels.get(b) ?? b),
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    if (await send(URL_DEVICES, "PATCH", { id: device.id, settings: form })) {
      toast.success("Guardado. El teléfono lo aplica en su próximo contacto.");
      await onChanged();
    }
    setBusy(false);
  }

  async function run(action: Action) {
    setBusy(true);
    const result = await send(URL_DEVICES, "PATCH", { id: device.id, action });
    if (result) {
      setCode(result.code ?? "");
      if (!result.code) toast.success("Listo");
      await onChanged();
    }
    setConfirm(null);
    setBusy(false);
  }

  const toggle = (key: "kioskEnabled" | "restrictApps" | "allowDebugging" | "allowAccounts", title: string, help: string) => (
    <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-200 px-3 py-2.5">
      <span>
        <span className="block text-sm font-semibold text-slate-800">{title}</span>
        <span className="block text-xs text-slate-500">{help}</span>
      </span>
      <input
        type="checkbox"
        checked={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.checked })}
        className="mt-1 h-4 w-4"
      />
    </label>
  );
  const button = (action: Action, text: string, className = SECONDARY) => (
    <button type="button" disabled={busy} onClick={() => (CONFIRM[action] ? setConfirm(action) : void run(action))} className={className}>
      {text}
    </button>
  );
  const checks: Array<[string, boolean]> = [
    ["Restricciones", device.policyActive],
    ["Ubicación", device.locationOn],
    ["Datos móviles", device.mobileDataOn],
    ["Bloqueo de pantalla", device.screenLockOn],
    ["Kiosko", device.kioskActive],
  ];

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Teléfono de ${device.messenger.nombre}`}
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">{device.messenger.nombre}</h2>
            <p className="text-sm text-slate-500">
              {STATUS[device.status].label}
              {device.osVersion ? ` · Android ${device.osVersion}` : ""}
              {device.appVersion ? ` · MDM ${device.appVersion}` : ""}
            </p>
          </div>
          <button type="button" autoFocus onClick={onClose} className={SECONDARY}>
            Cerrar
          </button>
        </div>

        {device.lastSyncAt ? (
          <ul className="mb-4 flex flex-wrap gap-2 text-xs font-semibold">
            {checks.map(([name, on]) => (
              <li key={name} className={cn("rounded-full border px-3 py-1", on ? STATUS.MANAGED.className : STATUS.RELEASED.className)}>
                {name}: {on ? "activo" : "inactivo"}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mb-4 flex flex-wrap gap-2">
          {device.status === "DRAFT" || device.status === "RELEASED" ? button("NEW_CODE", "Generar código de enrolamiento") : null}
          {device.pendingCommand ? button("CANCEL_COMMAND", `Cancelar: ${COMMAND_LABEL[device.pendingCommand]}`) : null}
          {device.status === "MANAGED" ? (
            <>
              {button("LOCK", "Bloquear pantalla")}
              {button("RELEASE", "Liberar")}
              {button("WIPE", "Borrar teléfono", DANGER)}
            </>
          ) : null}
          {device.status === "RELEASING" ? button("CANCEL_RELEASE", "Cancelar liberación") : null}
          {device.status === "RELEASING" || device.pendingCommand === "WIPE"
            ? button("MARK_RELEASED", "Marcar como liberado", DANGER)
            : null}
        </div>
        {device.pendingCommand === "WIPE" ? (
          <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            Borrado ordenado, sin confirmar. Un teléfono borrado deja de reportar; su último contacto fue{" "}
            {device.lastSyncAt ? formatDateTime(device.lastSyncAt) : "desconocido"}. Cuando veas que se borró, márcalo como
            liberado.
          </p>
        ) : null}
        {code ? (
          <div role="status" className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-slate-700">
            <p>Código de un solo uso. Vence en 24 horas y no se vuelve a mostrar:</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="rounded bg-white px-2 py-1 font-mono text-slate-900">{code}</code>
              <button
                type="button"
                onClick={async () =>
                  (await copyTextToClipboard(code)) ? toast.success("Código copiado") : toast.error("No se pudo copiar")
                }
                className={SECONDARY}
              >
                Copiar
              </button>
            </div>
          </div>
        ) : device.status === "DRAFT" && device.enrollExpiresAt ? (
          <p className="mb-4 text-xs text-slate-500">Hay un código que vence el {formatDateTime(device.enrollExpiresAt)}.</p>
        ) : null}

        <form onSubmit={save} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs font-semibold text-slate-600">
              Mensajero
              <select
                value={form.messengerId}
                onChange={(event) => setForm({ ...form, messengerId: event.target.value })}
                className={cn(INPUT, "mt-1")}
              >
                <option value={device.messengerId}>{device.messenger.nombre}</option>
                {messengers
                  .filter((item) => item.id !== device.messengerId)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.nombre}
                    </option>
                  ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              Etiqueta
              <input
                value={form.label}
                maxLength={120}
                onChange={(event) => setForm({ ...form, label: event.target.value })}
                className={cn(INPUT, "mt-1")}
              />
            </label>
          </div>
          {toggle("kioskEnabled", "Modo kiosko", "El teléfono solo muestra las apps permitidas y no se puede salir.")}
          {toggle("restrictApps", "Solo apps permitidas", "Bloquea las demás apps aunque el kiosko esté apagado.")}
          <fieldset className="rounded-xl border border-slate-200 p-3">
            <legend className="px-1 text-sm font-semibold text-slate-800">Apps permitidas</legend>
            <p className="mb-2 text-xs text-slate-500">
              La app de entregas se permite sola para los fijos con entregas.
              {device.installedApps ? "" : " La lista de apps instaladas llega cuando el teléfono se enrola."}
            </p>
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {apps.map((name) => (
                <label key={name} className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={form.allowedApps.includes(name)}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        allowedApps: event.target.checked
                          ? [...form.allowedApps, name]
                          : form.allowedApps.filter((item) => item !== name),
                      })
                    }
                  />
                  {labels.get(name) ?? name}
                  {labels.has(name) ? <span className="text-xs text-slate-400">{name}</span> : null}
                </label>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <input
                aria-label="Paquete de otra app"
                placeholder="Otra app, por ejemplo com.whatsapp"
                value={newApp}
                onChange={(event) => setNewApp(event.target.value)}
                className={INPUT}
              />
              <button
                type="button"
                disabled={!newApp.trim()}
                onClick={() => {
                  const name = newApp.trim();
                  if (!form.allowedApps.includes(name)) setForm({ ...form, allowedApps: [...form.allowedApps, name] });
                  setNewApp("");
                }}
                className={SECONDARY}
              >
                Agregar
              </button>
            </div>
          </fieldset>
          {toggle("allowAccounts", "Permitir agregar cuentas", "Por ejemplo, una cuenta de Google.")}
          {toggle("allowDebugging", "Permitir depuración USB", "Solo para teléfonos de prueba: permite quitar el control.")}
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? "Guardando..." : "Guardar"}
          </button>
        </form>
        <ConfirmDialog
          open={confirm !== null}
          title={(confirm && CONFIRM[confirm]?.title) || ""}
          message={(confirm && CONFIRM[confirm]?.message) || ""}
          confirmLabel={(confirm && CONFIRM[confirm]?.label) || ""}
          busy={busy}
          onConfirm={() => confirm && void run(confirm)}
          onCancel={() => setConfirm(null)}
        />
      </div>
    </div>
  );
}

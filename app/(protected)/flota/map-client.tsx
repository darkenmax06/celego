"use client";

import "leaflet/dist/leaflet.css";
import type { LayerGroup, Map as LeafletMap } from "leaflet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel } from "@/components/ui/panel";
import { buildTimeline, precisePoints, splitByGaps, type TimelineEntry } from "@/lib/mdm-route";
import { cn } from "@/lib/utils";
import type { MdmDeviceRow, MdmPayload, MdmPosition } from "./mdm-client";

type RoutePoint = MdmPosition & { speed: number | null; battery: number | null };
type Delivery = { id: string; capturedAt: string; latitude: number | null; longitude: number | null; customer: string };
type Route = { key: string; points: RoutePoint[]; deliveries: Delivery[] };
type Shape =
  | { kind: "line"; points: Array<[number, number]>; gap: boolean }
  | { kind: "dot"; point: [number, number]; color: string; radius: number; label: string; fixed?: boolean };

const REFRESH_MS = 30_000;
/** Older than this, a messenger is shown in grey: that is where they were, not where they are. */
const LIVE_MS = 5 * 60_000;
const SANTO_DOMINGO: [number, number] = [18.4861, -69.9312];
const TIME_ZONE = "America/Santo_Domingo";
const ARROW = "rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40";
const CHIP = "rounded-full border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50";
const INPUT = "mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900";

const DAY_MS = 86_400_000;
const shiftDay = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
const time = (value: string) =>
  new Intl.DateTimeFormat("es-DO", { timeZone: TIME_ZONE, timeStyle: "short" }).format(new Date(value));
const dateTime = (value: string) =>
  new Intl.DateTimeFormat("es-DO", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const latLng = (point: MdmPosition): [number, number] => [point.latitude, point.longitude];

function liveShapes(devices: MdmDeviceRow[], now: number): Shape[] {
  return devices.flatMap((device) => {
    const last = device.status === "MANAGED" ? device.lastPosition : null;
    if (!last) return [];
    const live = now - Date.parse(last.capturedAt) < LIVE_MS;
    return [
      {
        kind: "dot",
        point: latLng(last),
        color: live ? "#059669" : "#64748b",
        radius: 9,
        label: `${device.messenger.nombre} · ${live ? time(last.capturedAt) : dateTime(last.capturedAt)}`,
        fixed: true,
      },
    ];
  });
}

const pointLabel = (point: RoutePoint) =>
  [
    time(point.capturedAt),
    point.speed !== null ? `${Math.round(point.speed * 3.6)} km/h` : "",
    point.accuracy !== null ? `±${Math.round(point.accuracy)} m` : "",
    point.battery !== null ? `batería ${point.battery}%` : "",
  ]
    .filter(Boolean)
    .join(" · ");

const duration = (from: string, to: string) => {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const distance = (meters: number) => (meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1)} km`);

function routeShapes(points: RoutePoint[], timeline: TimelineEntry[], deliveries: Delivery[]): Shape[] {
  if (!points.length) return [];
  const parts = splitByGaps(points);
  const first = points[0];
  const last = points[points.length - 1];
  return [
    ...parts.slice(1).map((part, index): Shape => {
      const before = parts[index];
      return { kind: "line", points: [latLng(before[before.length - 1]), latLng(part[0])], gap: true };
    }),
    ...parts.map((part): Shape => ({ kind: "line", points: part.map(latLng), gap: false })),
    ...points.slice(1, -1).map((point): Shape => ({ kind: "dot", point: latLng(point), color: "#2563eb", radius: 4, label: pointLabel(point) })),
    ...timeline.filter((item) => item.kind === "stop").map(
      (item): Shape => ({
        kind: "dot",
        point: [item.latitude, item.longitude],
        color: "#d97706",
        radius: 10,
        label: `Parada de ${duration(item.from, item.to)} · ${time(item.from)} a ${time(item.to)}`,
      }),
    ),
    { kind: "dot", point: latLng(last), color: "#dc2626", radius: 9, label: `Último: ${pointLabel(last)}` },
    { kind: "dot", point: latLng(first), color: "#059669", radius: 7, label: `Inicio: ${pointLabel(first)}` },
    ...deliveries.flatMap((item): Shape[] =>
      item.latitude === null || item.longitude === null
        ? []
        : [{ kind: "dot", point: [item.latitude, item.longitude], color: "#7c3aed", radius: 8, label: `Entrega a ${item.customer} · ${time(item.capturedAt)}` }],
    ),
  ];
}

/** `viewKey` changes when the map should move to show everything; a refresh keeps the user's view. */
function MapView({ shapes, viewKey, focus }: { shapes: Shape[]; viewKey: string; focus: { point: [number, number]; label: string } | null }) {
  const container = useRef<HTMLDivElement>(null);
  const leaflet = useRef<{ L: typeof import("leaflet"); map: LeafletMap; layer: LayerGroup } | null>(null);
  const shownKey = useRef("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let closed = false;
    // Leaflet needs `window`, so it cannot be imported while rendering on the server.
    void import("leaflet").then((module) => {
      if (closed || !container.current) return;
      const L = module.default ?? module;
      const map = L.map(container.current).setView(SANTO_DOMINGO, 11);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      leaflet.current = { L, map, layer: L.layerGroup().addTo(map) };
      setReady(true);
    });
    return () => {
      closed = true;
      leaflet.current?.map.remove();
      leaflet.current = null;
    };
  }, []);

  useEffect(() => {
    if (!ready || !leaflet.current) return;
    const { L, map, layer } = leaflet.current;
    layer.clearLayers();
    for (const shape of shapes) {
      if (shape.kind === "line") {
        L.polyline(shape.points, shape.gap ? { color: "#94a3b8", weight: 2, dashArray: "4 8" } : { color: "#2563eb", weight: 4 }).addTo(layer);
        continue;
      }
      // A node, not a string: Leaflet would run HTML inside a messenger's name.
      const label = document.createElement("span");
      label.textContent = shape.label;
      L.circleMarker(shape.point, { radius: shape.radius, color: "#fff", weight: 2, fillColor: shape.color, fillOpacity: 1 })
        .bindTooltip(label, { permanent: shape.fixed, direction: "top", offset: [0, -8] })
        .addTo(layer);
    }
    const points = shapes.flatMap((shape) => (shape.kind === "line" ? shape.points : [shape.point]));
    if (points.length && shownKey.current !== viewKey) {
      // The timeline beside the map has just changed its width.
      map.invalidateSize({ animate: false });
      map.fitBounds(L.latLngBounds(points), { padding: [50, 50], maxZoom: 16 });
      shownKey.current = viewKey;
    }
  }, [ready, shapes, viewKey]);

  useEffect(() => {
    if (!ready || !leaflet.current || !focus) return;
    const { L, map } = leaflet.current;
    const label = document.createElement("span");
    label.textContent = focus.label;
    const marker = L.circleMarker(focus.point, { radius: 14, color: "#0f2544", weight: 4, fillOpacity: 0 })
      .bindTooltip(label, { permanent: true, direction: "top", offset: [0, -12] })
      .addTo(map);
    if (!map.getBounds().pad(-0.1).contains(focus.point)) map.panTo(focus.point);
    return () => {
      marker.remove();
    };
  }, [ready, focus]);

  return <div ref={container} role="region" aria-label="Mapa de mensajeros" className="isolate h-[60vh] min-h-[360px] rounded-2xl border border-slate-200" />;
}

const ENTRY: Record<TimelineEntry["kind"], { label: string; dot: string }> = {
  stop: { label: "Parada", dot: "bg-amber-600" },
  move: { label: "En movimiento", dot: "bg-blue-600" },
  gap: { label: "Sin reportes", dot: "bg-slate-400" },
};

function Timeline({
  entries,
  deliveries,
  onPick,
}: {
  entries: TimelineEntry[];
  deliveries: Delivery[];
  onPick: (moment: string) => void;
}) {
  const rows = [
    ...entries.map((item) => ({
      key: `${item.kind}-${item.from}`,
      at: item.from,
      dot: ENTRY[item.kind].dot,
      title: `${ENTRY[item.kind].label} · ${duration(item.from, item.to)}`,
      detail: `${time(item.from)} a ${time(item.to)}${item.kind === "move" ? ` · ${distance(item.meters)}` : ""}`,
    })),
    ...deliveries.map((item) => ({
      key: item.id,
      at: item.capturedAt,
      dot: "bg-violet-600",
      title: `Entrega a ${item.customer}`,
      detail: `${time(item.capturedAt)}${item.latitude === null ? " · sin ubicación" : ""}`,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <section aria-label="Línea de tiempo" className="max-h-[68vh] overflow-y-auto rounded-2xl border border-slate-200 p-3">
      <h3 className="px-2 pb-2 text-sm font-semibold text-slate-900">Línea de tiempo</h3>
      <ol>
        {rows.map((row) => (
          <li key={row.key}>
            <button type="button" onClick={() => onPick(row.at)} className="flex w-full gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50">
              <span aria-hidden className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", row.dot)} />
              <span>
                <span className="block text-sm font-semibold text-slate-800">{row.title}</span>
                <span className="block text-xs text-slate-500">{row.detail}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {!rows.length ? <p className="px-2 text-sm text-slate-500">Todavía no hay suficientes reportes para armarla.</p> : null}
    </section>
  );
}

export default function MapClient() {
  const [data, setData] = useState<MdmPayload | null>(null);
  const [messengerId, setMessengerId] = useState("");
  const [day, setDay] = useState(today);
  const [route, setRoute] = useState<Route | null>(null);
  /** Index of the point shown on the map, or null when nothing is picked. */
  const [picked, setPicked] = useState<number | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState("");
  const routeKey = messengerId ? `${messengerId}:${day}` : "";

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const get = async (url: string) => {
          const res = await fetch(url, { cache: "no-store", signal });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error);
          return json;
        };
        const params = new URLSearchParams({ messengerId, day });
        const [devices, positions] = await Promise.all([
          get("/api/admin/mdm-devices"),
          messengerId ? get(`/api/admin/mdm-positions?${params}`) : null,
        ]);
        setData(devices);
        setRoute(positions ? { key: routeKey, points: precisePoints(positions.positions as RoutePoint[]), deliveries: positions.deliveries } : null);
        setLoadedAt(Date.now());
        setError("");
      } catch (cause) {
        if (signal.aborted) return;
        setError((cause instanceof Error && cause.message) || "No se pudo cargar el mapa");
      }
    },
    [messengerId, day, routeKey],
  );

  useEffect(() => {
    // Aborting on change keeps a slow answer from replacing a newer selection.
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => void load(controller.signal), REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);

  const people = new Map<string, string>();
  data?.messengers.forEach((item) => people.set(item.id, item.nombre));
  data?.devices.forEach((device) => people.set(device.messengerId, device.messenger.nombre));
  const current = route && route.key === routeKey ? route : null;
  const points = current?.points ?? null;
  const timeline = useMemo(() => buildTimeline(current?.points ?? []), [current]);
  const shapes = useMemo(
    () =>
      messengerId
        ? routeShapes(current?.points ?? [], timeline, current?.deliveries ?? [])
        : liveShapes(data?.devices ?? [], loadedAt),
    [messengerId, current, timeline, data, loadedAt],
  );
  const pickedPoint = picked === null ? null : (points?.[picked] ?? null);
  const focus = useMemo(
    () => (pickedPoint ? { point: latLng(pickedPoint), label: pointLabel(pickedPoint) } : null),
    [pickedPoint],
  );
  const total = (kind: TimelineEntry["kind"]) => timeline.filter((item) => item.kind === kind);
  const show = (id: string, date: string) => {
    setMessengerId(id);
    setDay(date);
    setPicked(null);
  };
  /** Moves to the first point at or after a moment. */
  const pickTime = (moment: string) => {
    const index = points?.findIndex((point) => point.capturedAt >= moment) ?? -1;
    setPicked(index >= 0 ? index : (points?.length ?? 0) - 1);
  };

  let summary = "Cargando...";
  if (messengerId && points) {
    summary = points.length
      ? `De ${time(points[0].capturedAt)} a ${time(points[points.length - 1].capturedAt)} · ${distance(total("move").reduce((sum, item) => sum + item.meters, 0))} recorridos · ${total("stop").length} paradas · ${current?.deliveries.length ?? 0} entregas con foto`
      : "No hay ubicaciones ese día.";
  } else if (!messengerId && data) {
    summary = shapes.length
      ? `${shapes.length} mensajero(s) en el mapa. Verde: reportó en los últimos 5 minutos. Gris: última ubicación conocida.`
      : "Ningún teléfono gestionado ha reportado su ubicación.";
  }

  return (
    <Panel title="Mapa y rutas" subtitle="Elige un mensajero para ver su línea de tiempo y su recorrido de cualquiera de los últimos 90 días.">
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="min-w-[220px] flex-1 text-xs font-semibold text-slate-600">
          Ver
          <select value={messengerId} onChange={(event) => show(event.target.value, day)} className={INPUT}>
            <option value="">Todos, en vivo</option>
            {[...people].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => (
              <option key={id} value={id}>
                Ruta de {name}
              </option>
            ))}
          </select>
        </label>
        {messengerId ? (
          <div className="flex items-end gap-2">
            <button type="button" onClick={() => show(messengerId, shiftDay(day, -1))} aria-label="Día anterior" className={ARROW}>
              ‹
            </button>
            <label className="text-xs font-semibold text-slate-600">
              Día
              <input
                type="date"
                value={day}
                max={today()}
                onChange={(event) => event.target.value && show(messengerId, event.target.value)}
                className={INPUT}
              />
            </label>
            <button
              type="button"
              disabled={day >= today()}
              onClick={() => show(messengerId, shiftDay(day, 1))}
              aria-label="Día siguiente"
              className={ARROW}
            >
              ›
            </button>
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}. El mapa puede estar desactualizado.
        </p>
      ) : null}
      <p role="status" className="mb-3 text-sm text-slate-600">
        {summary}
      </p>
      {!messengerId && people.size ? (
        <div className="mb-3 flex flex-wrap gap-2">
          {[...people].map(([id, name]) => (
            <button key={id} type="button" onClick={() => show(id, today())} className={CHIP}>
              Ver el día de {name}
            </button>
          ))}
        </div>
      ) : null}
      <div className={cn("grid gap-4", messengerId && points?.length && "xl:grid-cols-[1fr_340px]")}>
        <div>
          <MapView shapes={shapes} viewKey={routeKey || "live"} focus={focus} />
          {messengerId && points && points.length > 1 ? (
            <label className="mt-3 block text-xs font-semibold text-slate-600">
              Repasar el día {pickedPoint ? `· ${pointLabel(pickedPoint)}` : ""}
              <input
                type="range"
                min={0}
                max={points.length - 1}
                value={picked ?? points.length - 1}
                aria-valuetext={time(points[picked ?? points.length - 1].capturedAt)}
                onChange={(event) => setPicked(Number(event.target.value))}
                className="mt-2 w-full accent-[#0f2544]"
              />
            </label>
          ) : null}
        </div>
        {messengerId && current && points?.length ? (
          <Timeline entries={timeline} deliveries={current.deliveries} onPick={pickTime} />
        ) : null}
      </div>
    </Panel>
  );
}

"use client";

import "leaflet/dist/leaflet.css";
import type { LayerGroup, Map as LeafletMap } from "leaflet";
import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "@/components/ui/panel";
import { splitByGaps } from "@/lib/mdm-route";
import { cn } from "@/lib/utils";
import type { MdmDeviceRow, MdmPayload, MdmPosition } from "./mdm-client";

type RoutePoint = MdmPosition & { speed: number | null; battery: number | null };
type Shape =
  | { kind: "line"; points: Array<[number, number]>; gap: boolean }
  | { kind: "dot"; point: [number, number]; color: string; radius: number; label: string; fixed?: boolean };

const REFRESH_MS = 30_000;
/** Older than this, a messenger is shown in grey: that is where they were, not where they are. */
const LIVE_MS = 5 * 60_000;
const SANTO_DOMINGO: [number, number] = [18.4861, -69.9312];
const TIME_ZONE = "America/Santo_Domingo";
const INPUT = "mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900";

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

function routeShapes(points: RoutePoint[]): Shape[] {
  if (!points.length) return [];
  const parts = splitByGaps(points);
  const label = (point: RoutePoint) =>
    [
      time(point.capturedAt),
      point.speed !== null ? `${Math.round(point.speed * 3.6)} km/h` : "",
      point.accuracy !== null ? `±${Math.round(point.accuracy)} m` : "",
      point.battery !== null ? `batería ${point.battery}%` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = points[0];
  const last = points[points.length - 1];
  return [
    ...parts.slice(1).map((part, index): Shape => {
      const before = parts[index];
      return { kind: "line", points: [latLng(before[before.length - 1]), latLng(part[0])], gap: true };
    }),
    ...parts.map((part): Shape => ({ kind: "line", points: part.map(latLng), gap: false })),
    ...points.slice(1, -1).map((point): Shape => ({ kind: "dot", point: latLng(point), color: "#2563eb", radius: 4, label: label(point) })),
    { kind: "dot", point: latLng(last), color: "#dc2626", radius: 9, label: `Último: ${label(last)}` },
    { kind: "dot", point: latLng(first), color: "#059669", radius: 7, label: `Inicio: ${label(first)}` },
  ];
}

/** `viewKey` changes when the map should move to show everything; a refresh keeps the user's view. */
function MapView({ shapes, viewKey }: { shapes: Shape[]; viewKey: string }) {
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
      map.fitBounds(L.latLngBounds(points), { padding: [50, 50], maxZoom: 16 });
      shownKey.current = viewKey;
    }
  }, [ready, shapes, viewKey]);

  return <div ref={container} role="region" aria-label="Mapa de mensajeros" className="isolate h-[60vh] min-h-[360px] rounded-2xl border border-slate-200" />;
}

export default function MapClient() {
  const [data, setData] = useState<MdmPayload | null>(null);
  const [messengerId, setMessengerId] = useState("");
  const [day, setDay] = useState(today);
  const [route, setRoute] = useState<{ key: string; points: RoutePoint[] } | null>(null);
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
        setRoute(positions ? { key: routeKey, points: positions.positions } : null);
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
  const points = route && route.key === routeKey ? route.points : null;
  const shapes = messengerId ? routeShapes(points ?? []) : liveShapes(data?.devices ?? [], loadedAt);

  let summary = "Cargando...";
  if (messengerId && points) {
    summary = points.length
      ? `Ubicaciones: ${points.length} (${time(points[0].capturedAt)} a ${time(points[points.length - 1].capturedAt)}). Las líneas punteadas son tramos sin reportes.`
      : "No hay ubicaciones ese día.";
  } else if (!messengerId && data) {
    summary = shapes.length
      ? `${shapes.length} mensajero(s) en el mapa. Verde: reportó en los últimos 5 minutos. Gris: última ubicación conocida.`
      : "Ningún teléfono gestionado ha reportado su ubicación.";
  }

  return (
    <Panel title="Mapa y rutas" subtitle="Ubicación actual de los mensajeros fijos y su recorrido por día. Se actualiza cada 30 segundos.">
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="min-w-[220px] flex-1 text-xs font-semibold text-slate-600">
          Ver
          <select value={messengerId} onChange={(event) => setMessengerId(event.target.value)} className={INPUT}>
            <option value="">Todos, en vivo</option>
            {[...people].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => (
              <option key={id} value={id}>
                Ruta de {name}
              </option>
            ))}
          </select>
        </label>
        <label className={cn("text-xs font-semibold text-slate-600", !messengerId && "opacity-50")}>
          Día
          <input
            type="date"
            value={day}
            max={today()}
            disabled={!messengerId}
            onChange={(event) => event.target.value && setDay(event.target.value)}
            className={INPUT}
          />
        </label>
      </div>
      {error ? (
        <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}. El mapa puede estar desactualizado.
        </p>
      ) : null}
      <p role="status" className="mb-3 text-sm text-slate-600">
        {summary}
      </p>
      <MapView shapes={shapes} viewKey={routeKey || "live"} />
    </Panel>
  );
}

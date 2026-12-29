import { Platform } from "react-native";
import type { AppState, Assignment, Delivery, Incident } from "./state";

const TIMEOUT_MS = 20_000;
/** Two photos over a weak mobile network. */
const UPLOAD_TIMEOUT_MS = 120_000;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(url: string, init: RequestInit, timeout = TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? `Celego respondió ${res.status}`, res.status);
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

const auth = (state: AppState) => ({ Authorization: `Bearer ${state.token}` });
const json = (state: AppState, body: object): RequestInit => ({
  method: "POST",
  headers: { ...auth(state), "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function login(baseUrl: string, email: string, password: string) {
  return call<{ token: string; user: { id: string; name: string } }>(`${baseUrl}/api/mobile/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
}

/** Registers the phone the first time; later it only tells the office that it is alive. */
export async function registerDevice(state: AppState, deviceId: string) {
  const res = await call<{ device: { status: string } }>(
    `${state.baseUrl}/api/mobile/devices`,
    json(state, { deviceId, platform: Platform.OS.toUpperCase() }),
  );
  return res.device.status;
}

export async function fetchAssignments(state: AppState, deviceId: string) {
  const all: Assignment[] = [];
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page += 1) {
    const params = new URLSearchParams({ deviceId, page: String(page), pageSize: "200" });
    const res = await call<{ assignments: Assignment[]; totalPages: number }>(
      `${state.baseUrl}/api/mobile/assignments?${params}`,
      { headers: auth(state) },
    );
    all.push(...res.assignments);
    totalPages = res.totalPages;
  }
  return all;
}

export function sendDelivery(state: AppState, deviceId: string, delivery: Delivery) {
  const form = new FormData();
  const fields: Record<string, string | number | undefined> = {
    id: delivery.id,
    cardId: delivery.cardId,
    deviceId,
    capturedAt: delivery.capturedAt,
    ...delivery.place,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(key, String(value));
  }
  // React Native reads the file from this shape; its FormData type does not know it.
  const photo = (uri: string, name: string) => ({ uri, name, type: "image/jpeg" }) as unknown as Blob;
  form.append("receipt", photo(delivery.receiptUri, "acuse.jpg"));
  form.append("idPhoto", photo(delivery.idUri, "cedula.jpg"));
  return call<{ ok: true }>(
    `${state.baseUrl}/api/mobile/entregas`,
    { method: "POST", headers: auth(state), body: form },
    UPLOAD_TIMEOUT_MS,
  );
}

export function sendIncident(state: AppState, deviceId: string, incident: Incident) {
  return call(
    `${state.baseUrl}/api/mobile/incidents`,
    json(state, {
      incidentId: incident.id,
      deviceId,
      cardId: incident.cardId,
      routeItemId: incident.routeItemId,
      type: "OTHER",
      severity: "MEDIUM",
      title: "Incidencia de entrega",
      description: incident.description,
      reportedAt: incident.createdAt,
    }),
  );
}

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

/**
 * XMLHttpRequest and not fetch: React Native answers fetch through a JS timer, and
 * those stop while the app is not on screen, so background sending would hang.
 */
function call<T>(url: string, init: { method?: string; headers?: Record<string, string>; body?: string | FormData }, timeout = TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(init.method ?? "GET", url);
    for (const [name, value] of Object.entries(init.headers ?? {})) request.setRequestHeader(name, value);
    request.timeout = timeout;
    request.onload = () => {
      let body: (T & { error?: string }) | null = null;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        // Not from Celego, such as an error page from a proxy. Never counts as sent.
      }
      if (body && request.status >= 200 && request.status < 300) resolve(body);
      else reject(new ApiError(body?.error ?? `Celego respondió ${request.status}`, request.status));
    };
    request.onerror = () => reject(new Error("Network request failed"));
    request.ontimeout = () => reject(new Error("Network request timed out"));
    request.send(init.body);
  });
}

const auth = (state: AppState) => ({ Authorization: `Bearer ${state.token}` });
const json = (state: AppState, body: object) => ({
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

import * as Application from "expo-application";
import * as BackgroundTask from "expo-background-task";
import { File } from "expo-file-system";
import { Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import { ApiError, fetchAssignments, registerDevice, sendDelivery, sendIncident } from "./api";
import { type AppState, EMPTY_STATE, loadState, saveState } from "./state";

/*
 * The state lives here and not in a component, because Android also starts this
 * code without any screen, to send what is waiting while the app is closed.
 */
let state: AppState = EMPTY_STATE;
let loading: Promise<void> | null = null;
let syncing = false;
const listeners = new Set<() => void>();

export const getState = () => state;

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function ensureLoaded() {
  loading ??= loadState().then((saved) => {
    state = saved;
    listeners.forEach((listener) => listener());
  });
  return loading;
}

export async function update(change: (current: AppState) => Partial<AppState>) {
  state = { ...state, ...change(state) };
  listeners.forEach((listener) => listener());
  await saveState(state);
}

/** Stays the same while the app is installed; the office activates this code. */
async function readDeviceId() {
  if (Platform.OS === "android") return `DEV-${(Application.getAndroidId() ?? "").slice(-10).toUpperCase()}`;
  const id = await Application.getIosIdForVendorAsync();
  // iOS has none until the phone is unlocked for the first time after a restart.
  if (!id) throw new Error("El iPhone todavía no está listo. Desbloquéalo e intenta de nuevo.");
  return `IOS-${id.replace(/-/g, "").slice(-12)}`;
}

function deletePhoto(uri: string) {
  try {
    new File(uri).delete();
  } catch {
    // Already gone.
  }
}

/**
 * Sends what is waiting, then brings the assigned cards. Returns what to tell the
 * messenger, or null when there was nothing to do or it was already running.
 */
export async function sync(): Promise<string | null> {
  if (syncing || !state.token) return null;
  syncing = true;
  try {
    const deviceId = await readDeviceId();
    const status = await registerDevice(state, deviceId);
    if (status !== "ACTIVE") return `Este teléfono espera que la oficina lo active.\nCódigo: ${deviceId}`;
    for (const delivery of state.deliveries) {
      try {
        await sendDelivery(state, deviceId, delivery);
        await update((s) => ({
          deliveries: s.deliveries.filter((item) => item.id !== delivery.id),
          assignments: s.assignments.filter((item) => item.cardId !== delivery.cardId),
        }));
        deletePhoto(delivery.receiptUri);
        deletePhoto(delivery.idUri);
      } catch (error) {
        // No network or no session: the rest would fail too.
        if (!(error instanceof ApiError) || error.status === 401) throw error;
        await update((s) => ({
          deliveries: s.deliveries.map((item) =>
            item.id === delivery.id ? { ...item, lastError: error.message } : item,
          ),
        }));
      }
    }
    for (const incident of state.incidents) {
      await sendIncident(state, deviceId, incident);
      await update((s) => ({ incidents: s.incidents.filter((item) => item.id !== incident.id) }));
    }
    const assignments = await fetchAssignments(state, deviceId);
    await update(() => ({ assignments, syncedAt: new Date().toISOString() }));
    return "";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await update(() => ({ token: "" }));
      return "Tu sesión venció. Entra de nuevo; tus entregas pendientes siguen guardadas.";
    }
    return error instanceof ApiError
      ? error.message
      : "Sin conexión con Celego. Puedes seguir: las entregas se enviarán solas.";
  } finally {
    syncing = false;
  }
}

const TASK = "celego-send-pending";
/** The shortest period Android allows; it also waits for a network. */
const EVERY_MINUTES = 15;

TaskManager.defineTask(TASK, async () => {
  try {
    await ensureLoaded();
    await sync();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Safe to repeat: the system keeps the task after a restart. */
export async function startBackgroundSync() {
  if (await TaskManager.isTaskRegisteredAsync(TASK)) return;
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES });
}

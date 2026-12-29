import AsyncStorage from "@react-native-async-storage/async-storage";

export type Verification = { salt: string; hash: string; last4: string };

export type Assignment = {
  cardId: string;
  routeItemId?: string;
  recipientName: string;
  addressLine?: string;
  province?: string;
  zone?: string;
  scanVerification: Verification;
};

export type Place = { latitude: number; longitude: number; accuracy?: number };

/** A finished delivery that Celego has not confirmed yet. Its photos live in the app's own folder. */
export type Delivery = {
  id: string;
  cardId: string;
  recipientName: string;
  capturedAt: string;
  place: Place | null;
  receiptUri: string;
  idUri: string;
  lastError?: string;
};

export type Incident = {
  id: string;
  cardId: string;
  routeItemId?: string;
  description: string;
  createdAt: string;
};

export type AppState = {
  baseUrl: string;
  email: string;
  token: string;
  user: { id: string; name: string } | null;
  assignments: Assignment[];
  syncedAt: string;
  deliveries: Delivery[];
  incidents: Incident[];
};

const KEY = "celego_entregas_v2";

export const EMPTY_STATE: AppState = {
  baseUrl: process.env.EXPO_PUBLIC_API_URL ?? "http://10.0.2.2:3800",
  email: "",
  token: "",
  user: null,
  assignments: [],
  syncedAt: "",
  deliveries: [],
  incidents: [],
};

export async function loadState(): Promise<AppState> {
  const raw = await AsyncStorage.getItem(KEY);
  return raw ? { ...EMPTY_STATE, ...(JSON.parse(raw) as AppState) } : EMPTY_STATE;
}

export function saveState(state: AppState) {
  return AsyncStorage.setItem(KEY, JSON.stringify(state));
}

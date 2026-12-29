import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState as PhoneState,
  BackHandler,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Application from "expo-application";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import * as ScreenCapture from "expo-screen-capture";
import { File, Paths } from "expo-file-system";
import { useCameraPermissions } from "expo-camera";
import { ApiError, fetchAssignments, login, registerDevice, sendDelivery, sendIncident } from "./src/api";
import { PhotoScreen, ScanScreen } from "./src/CameraScreens";
import { findScanned } from "./src/scan";
import { type AppState, type Assignment, EMPTY_STATE, loadState, type Place, saveState } from "./src/state";
import { styles } from "./src/styles";

const SYNC_MS = 60_000;
const LOCATION_WAIT_MS = 15_000;

type Screen = { name: "home" } | { name: "scan" } | { name: "photos"; card: Assignment } | { name: "problem"; card: Assignment };

/** The place now, or the last one the phone knew if a new one takes too long. */
async function currentPlace(): Promise<Place | null> {
  const wait = new Promise<null>((resolve) => setTimeout(() => resolve(null), LOCATION_WAIT_MS));
  const found =
    (await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null),
      wait,
    ])) ?? (await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 }).catch(() => null));
  return found
    ? {
        latitude: found.coords.latitude,
        longitude: found.coords.longitude,
        accuracy: found.coords.accuracy ?? undefined,
      }
    : null;
}

/** Stays the same while the app is installed; the office activates this code. */
async function readDeviceId() {
  if (Platform.OS === "android") return `DEV-${(Application.getAndroidId() ?? "").slice(-10).toUpperCase()}`;
  const id = await Application.getIosIdForVendorAsync();
  // iOS has none until the phone is unlocked for the first time after a restart.
  if (!id) throw new Error("El iPhone todavía no está listo. Desbloquéalo e intenta de nuevo.");
  return `IOS-${id.replace(/-/g, "").slice(-12)}`;
}

/** Moves a photo out of the camera's cache, which the system may empty. */
function keepPhoto(uri: string, name: string) {
  const target = new File(Paths.document, name);
  new File(uri).move(target);
  return target.uri;
}

function deletePhoto(uri: string) {
  try {
    new File(uri).delete();
  } catch {
    // Already gone.
  }
}

export default function App() {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [cameraPermission, requestCamera] = useCameraPermissions();
  // Timers and uploads outlive a render: they read the latest state here.
  const latest = useRef(state);
  const syncing = useRef(false);
  const place = useRef<Promise<Place | null> | null>(null);

  const update = useCallback(async (change: (current: AppState) => Partial<AppState>) => {
    latest.current = { ...latest.current, ...change(latest.current) };
    setState(latest.current);
    await saveState(latest.current);
  }, []);

  useEffect(() => {
    void ScreenCapture.preventScreenCaptureAsync();
    void loadState()
      .then((saved) => {
        latest.current = saved;
        setState(saved);
      })
      .catch(() => setMessage("No se pudieron leer los datos guardados en el teléfono"))
      .finally(() => setLoaded(true));
  }, []);

  /** Sends what is waiting, then brings the assigned cards. Runs on its own every minute. */
  const sync = useCallback(async () => {
    if (syncing.current || !latest.current.token) return;
    syncing.current = true;
    try {
      const deviceId = await readDeviceId();
      const status = await registerDevice(latest.current, deviceId);
      if (status !== "ACTIVE") {
        setMessage(`Este teléfono espera que la oficina lo active.\nCódigo: ${deviceId}`);
        return;
      }
      for (const delivery of latest.current.deliveries) {
        try {
          await sendDelivery(latest.current, deviceId, delivery);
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
      for (const incident of latest.current.incidents) {
        await sendIncident(latest.current, deviceId, incident);
        await update((s) => ({ incidents: s.incidents.filter((item) => item.id !== incident.id) }));
      }
      const assignments = await fetchAssignments(latest.current, deviceId);
      await update(() => ({ assignments, syncedAt: new Date().toISOString() }));
      setMessage("");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await update(() => ({ token: "" }));
        setMessage("Tu sesión venció. Entra de nuevo; tus entregas pendientes siguen guardadas.");
      } else {
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Sin conexión con Celego. Puedes seguir: las entregas se enviarán solas.",
        );
      }
    } finally {
      syncing.current = false;
    }
  }, [update]);

  useEffect(() => {
    if (!loaded || !state.token) return;
    void sync();
    const timer = setInterval(() => void sync(), SYNC_MS);
    const listener = PhoneState.addEventListener("change", (next) => {
      if (next === "active") void sync();
    });
    return () => {
      clearInterval(timer);
      listener.remove();
    };
  }, [loaded, state.token, sync]);

  // Android's back button returns to the list; from the list it leaves the app as usual.
  useEffect(() => {
    if (screen.name === "home") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      setScreen({ name: "home" });
      return true;
    });
    return () => listener.remove();
  }, [screen.name]);

  async function enter() {
    setBusy(true);
    setMessage("");
    try {
      const baseUrl = state.baseUrl.trim().replace(/\/+$/, "");
      const result = await login(baseUrl, state.email.trim(), password);
      const waiting = latest.current.deliveries.length + latest.current.incidents.length;
      if (waiting && latest.current.user && latest.current.user.id !== result.user.id) {
        setMessage(`${latest.current.user.name} tiene entregas sin enviar en este teléfono. Debe entrar primero para enviarlas.`);
        return;
      }
      setPassword("");
      await update(() => ({ baseUrl, token: result.token, user: result.user }));
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "No se pudo conectar con Celego. Revisa la dirección y la red.");
    } finally {
      setBusy(false);
    }
  }

  function leave() {
    if (state.deliveries.length || state.incidents.length) {
      Alert.alert("Hay pendientes", "Espera a que se envíen tus entregas antes de salir. Se perderían.");
      return;
    }
    setMessage("");
    void update((s) => ({ ...EMPTY_STATE, baseUrl: s.baseUrl, email: s.email }));
  }

  async function startScan() {
    const camera = cameraPermission?.granted ? cameraPermission : await requestCamera();
    const location = await Location.requestForegroundPermissionsAsync();
    if (!camera.granted || !location.granted) {
      Alert.alert("Faltan permisos", "Activa la cámara y la ubicación para Celego en los ajustes del teléfono.");
      return false;
    }
    return true;
  }

  function openPhotos(card: Assignment) {
    // Asked for now, so it is usually ready when the photos are done.
    place.current = currentPlace();
    setScreen({ name: "photos", card });
  }

  async function onCode(code: string) {
    const found = await findScanned(code, pendingCards);
    if (!found.length) return false;
    if (found.length === 1) {
      openPhotos(found[0]);
    } else {
      setSearch(found[0].scanVerification.last4);
      setMessage("Hay más de una tarjeta con ese número. Elige la correcta.");
      setScreen({ name: "home" });
    }
    return true;
  }

  async function finish(card: Assignment, receiptUri: string, idUri: string) {
    const id = Crypto.randomUUID();
    const found = await place.current;
    const delivery = {
      id,
      cardId: card.cardId,
      recipientName: card.recipientName,
      capturedAt: new Date().toISOString(),
      place: found,
      receiptUri: keepPhoto(receiptUri, `${id}-acuse.jpg`),
      idUri: keepPhoto(idUri, `${id}-cedula.jpg`),
    };
    await update((s) => ({ deliveries: [...s.deliveries, delivery] }));
    setSearch("");
    setScreen({ name: "home" });
    Alert.alert(
      "Entrega guardada",
      found ? "Se envía a Celego en cuanto haya conexión." : "Se guardó sin ubicación porque el teléfono no la pudo obtener.",
    );
    void sync();
  }

  async function reportProblem(card: Assignment) {
    await update((s) => ({
      incidents: [
        ...s.incidents,
        {
          id: `INC-${Crypto.randomUUID()}`,
          cardId: card.cardId,
          routeItemId: card.routeItemId,
          description: note.trim(),
          createdAt: new Date().toISOString(),
        },
      ],
    }));
    setNote("");
    setScreen({ name: "home" });
    void sync();
  }

  const pendingCards = useMemo(() => {
    const delivered = new Set(state.deliveries.map((item) => item.cardId));
    return state.assignments.filter((item) => !delivered.has(item.cardId));
  }, [state.assignments, state.deliveries]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return pendingCards.filter((item) =>
      [item.recipientName, item.addressLine, item.zone, item.province, item.scanVerification.last4].some((value) =>
        value?.toLowerCase().includes(term),
      ),
    );
  }, [pendingCards, search]);

  if (!loaded) return <View style={styles.safe} />;

  if (!state.token) {
    return (
      <View style={styles.safe}>
        <StatusBar style="light" />
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 60 }]} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Celego Entregas</Text>
          {message ? <Text style={styles.status}>{message}</Text> : null}
          <TextInput style={styles.input} value={state.email} onChangeText={(email) => void update(() => ({ email }))} placeholder="Correo" accessibilityLabel="Correo" autoCapitalize="none" keyboardType="email-address" />
          <TextInput style={styles.input} value={password} onChangeText={setPassword} placeholder="Contraseña" accessibilityLabel="Contraseña" secureTextEntry />
          <TextInput style={styles.input} value={state.baseUrl} onChangeText={(baseUrl) => void update(() => ({ baseUrl }))} placeholder="Dirección de Celego" accessibilityLabel="Dirección de Celego" autoCapitalize="none" keyboardType="url" />
          <Pressable style={[styles.scanBtn, busy && styles.disabled]} disabled={busy} onPress={() => void enter()}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.scanText}>Entrar</Text>}
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  const home = () => setScreen({ name: "home" });
  if (screen.name === "scan") return <ScanScreen onCode={onCode} onCancel={home} />;
  if (screen.name === "photos") {
    const { card } = screen;
    return <PhotoScreen card={card} onDone={(receipt, id) => finish(card, receipt, id)} onCancel={home} />;
  }
  if (screen.name === "problem") {
    const { card } = screen;
    return (
      <View style={styles.safe}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 60 }]} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Problema con {card.recipientName}</Text>
          <TextInput style={[styles.input, { minHeight: 110, textAlignVertical: "top" }]} value={note} onChangeText={setNote} placeholder="Qué pasó" accessibilityLabel="Qué pasó" multiline maxLength={400} />
          <View style={styles.row}>
            <Pressable style={styles.secondaryBtn} onPress={home}>
              <Text style={styles.btnText}>Cancelar</Text>
            </Pressable>
            <Pressable style={[styles.primaryBtn, !note.trim() && styles.disabled]} disabled={!note.trim()} onPress={() => void reportProblem(card)}>
              <Text style={styles.btnText}>Enviar</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.safe}>
      <StatusBar style="light" />
      <View style={styles.topBar}>
        <Text style={styles.title}>{state.user?.name}</Text>
        <Pressable style={styles.outlineBtn} onPress={leave}>
          <Text style={styles.btnText}>Salir</Text>
        </Pressable>
      </View>
      <FlatList
        data={visible}
        keyExtractor={(item) => item.cardId}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            <Text style={styles.status} accessibilityLiveRegion="polite">
              {message ||
                `${pendingCards.length} por entregar · actualizado ${state.syncedAt ? new Date(state.syncedAt).toLocaleTimeString("es-DO") : "nunca"}`}
            </Text>
            <Pressable style={styles.scanBtn} onPress={() => void startScan().then((ok) => ok && setScreen({ name: "scan" }))}>
              <Text style={styles.scanText}>Escanear acuse</Text>
            </Pressable>
            {state.deliveries.map((item) => (
              <View key={item.id} style={styles.card}>
                <Text style={styles.name}>{item.recipientName}</Text>
                <Text style={item.lastError ? styles.error : styles.muted}>
                  {item.lastError ? `No se pudo enviar: ${item.lastError}` : "Entregada, esperando envío"}
                </Text>
              </View>
            ))}
            <TextInput style={styles.input} value={search} onChangeText={setSearch} placeholder="Buscar por nombre, dirección o últimos 4" accessibilityLabel="Buscar tarjeta" />
          </View>
        }
        ListEmptyComponent={<Text style={styles.status}>{search ? "Nada coincide con la búsqueda." : "No tienes tarjetas asignadas."}</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Text style={styles.name}>{item.recipientName}</Text>
            <Text style={styles.muted}>{[item.addressLine, item.zone, item.province].filter(Boolean).join(" · ")}</Text>
            <Text style={styles.muted}>Tarjeta terminada en {item.scanVerification.last4}</Text>
            <View style={styles.row}>
              <Pressable style={styles.secondaryBtn} onPress={() => setScreen({ name: "problem", card: item })}>
                <Text style={styles.btnText}>Problema</Text>
              </Pressable>
              <Pressable style={styles.primaryBtn} onPress={() => void startScan().then((ok) => ok && openPhotos(item))}>
                <Text style={styles.btnText}>Entregar</Text>
              </Pressable>
            </View>
          </View>
        )}
      />
    </View>
  );
}

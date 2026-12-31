import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState as PhoneState,
  BackHandler,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import * as ScreenCapture from "expo-screen-capture";
import { File, Paths } from "expo-file-system";
import { useCameraPermissions } from "expo-camera";
import { ApiError, login } from "./src/api";
import { PhotoScreen, ScanScreen } from "./src/CameraScreens";
import { findScanned } from "./src/scan";
import { type AppState as SavedState, type Assignment, EMPTY_STATE, type Place } from "./src/state";
import { styles } from "./src/styles";
import { ensureLoaded, getState, startBackgroundSync, subscribe, sync, update } from "./src/sync";

const SYNC_MS = 60_000;
const LOCATION_WAIT_MS = 15_000;

function notDelivered({ assignments, deliveries }: Pick<SavedState, "assignments" | "deliveries">) {
  const delivered = new Set(deliveries.map((item) => item.cardId));
  return assignments.filter((item) => !delivered.has(item.cardId));
}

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

/** Moves a photo out of the camera's cache, which the system may empty. */
function keepPhoto(uri: string, name: string) {
  const target = new File(Paths.document, name);
  new File(uri).move(target);
  return target.uri;
}

export default function App() {
  const state = useSyncExternalStore(subscribe, getState);
  const [loaded, setLoaded] = useState(false);
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [cameraPermission, requestCamera] = useCameraPermissions();
  const place = useRef<Promise<Place | null> | null>(null);

  useEffect(() => {
    void ScreenCapture.preventScreenCaptureAsync();
    void ensureLoaded()
      .catch(() => setMessage("No se pudieron leer los datos guardados en el teléfono"))
      .finally(() => setLoaded(true));
  }, []);

  const refresh = useCallback(async () => {
    const result = await sync();
    if (result !== null) setMessage(result);
  }, []);

  useEffect(() => {
    if (!loaded || !state.token) return;
    void refresh();
    // Without it deliveries still go out while the app is open.
    startBackgroundSync().catch(() => undefined);
    const timer = setInterval(() => void refresh(), SYNC_MS);
    const listener = PhoneState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => {
      clearInterval(timer);
      listener.remove();
    };
  }, [loaded, state.token, refresh]);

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
      const { deliveries, incidents, user } = getState();
      if (deliveries.length + incidents.length && user && user.id !== result.user.id) {
        setMessage(`${user.name} tiene entregas sin enviar en este teléfono. Debe entrar primero para enviarlas.`);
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

  /** Returns why the receipt cannot be delivered, or null when it can. */
  async function onCode(code: string) {
    let found = await findScanned(code, notDelivered(state));
    if (!found.length) {
      // The office may have just assigned it. The answer also tells whether this phone may receive cards.
      const problem = await sync();
      found = await findScanned(code, notDelivered(getState()));
      if (!found.length) return problem || `La tarjeta terminada en ${code.slice(-4)} no está entre tus asignadas`;
    }
    if (found.length === 1) {
      openPhotos(found[0]);
    } else {
      setSearch(found[0].scanVerification.last4);
      setMessage("Hay más de una tarjeta con ese número. Elige la correcta.");
      setScreen({ name: "home" });
    }
    return null;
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
    void refresh();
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
    void refresh();
  }

  const pendingCards = useMemo(() => notDelivered(state), [state]);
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

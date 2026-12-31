import { useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Pressable, Text, View } from "react-native";
import { CameraView } from "expo-camera";
import type { Assignment } from "./state";
import { styles } from "./styles";

/** Reads the receipt's barcode. The bank's QR is not requested, so it is ignored. */
export function ScanScreen({ onCode, onCancel }: { onCode: (code: string) => Promise<string | null>; onCancel: () => void }) {
  const busy = useRef(false);
  const rejected = useRef("");
  const [message, setMessage] = useState("Apunta al código de barras del acuse");
  const [torch, setTorch] = useState(false);

  async function read(code: string) {
    // The camera repeats the same reading many times a second.
    if (busy.current || code === rejected.current) return;
    busy.current = true;
    try {
      setMessage("Buscando la tarjeta…");
      const problem = await onCode(code);
      if (problem) {
        rejected.current = code;
        setMessage(problem);
      }
    } finally {
      busy.current = false;
    }
  }

  return (
    <View style={styles.camera}>
      <CameraView
        style={{ flex: 1 }}
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: ["code39"] }}
        onBarcodeScanned={({ data }) => void read(data)}
      />
      <View style={styles.cameraPanel}>
        <Text style={styles.cameraText} accessibilityLiveRegion="polite">
          {message}
        </Text>
        <View style={styles.row}>
          <Pressable style={styles.secondaryBtn} onPress={onCancel}>
            <Text style={styles.btnText}>Cancelar</Text>
          </Pressable>
          <Pressable style={styles.secondaryBtn} onPress={() => setTorch(!torch)}>
            <Text style={styles.btnText}>{torch ? "Apagar luz" : "Encender luz"}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const STEPS = ["Foto 1 de 2: acuse firmado", "Foto 2 de 2: cédula"];

/** Takes both photos, one after the other; each one can be repeated. */
export function PhotoScreen({
  card,
  onDone,
  onCancel,
}: {
  card: Assignment;
  onDone: (receiptUri: string, idUri: string) => Promise<void>;
  onCancel: () => void;
}) {
  const camera = useRef<CameraView>(null);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [preview, setPreview] = useState("");
  const [ready, setReady] = useState(false);
  const [flash, setFlash] = useState(false);
  const [busy, setBusy] = useState(false);

  async function take() {
    setBusy(true);
    try {
      const photo = await camera.current?.takePictureAsync({ quality: 0.6 });
      if (photo) setPreview(photo.uri);
    } catch {
      Alert.alert("Cámara", "No se pudo tomar la foto. Intenta de nuevo.");
    }
    setBusy(false);
  }

  async function accept() {
    const next = [...accepted, preview];
    if (next.length < STEPS.length) {
      setAccepted(next);
      setPreview("");
      setReady(false);
      return;
    }
    setBusy(true);
    try {
      await onDone(next[0], next[1]);
    } catch {
      Alert.alert("Entrega", "No se pudo guardar la entrega. Revisa el espacio del teléfono e intenta de nuevo.");
      setBusy(false);
    }
  }

  return (
    <View style={styles.camera}>
      <View style={styles.cameraPanel}>
        <View style={styles.cameraHeader}>
          <Text style={styles.cameraTitle}>{STEPS[accepted.length]}</Text>
          {preview ? null : (
            <Pressable
              style={[styles.outlineBtn, flash && styles.flashOn]}
              onPress={() => setFlash(!flash)}
              accessibilityRole="switch"
              accessibilityState={{ checked: flash }}
              accessibilityLabel="Flash"
            >
              <Text style={[styles.btnText, flash && styles.flashOnText]}>{flash ? "Flash: sí" : "Flash: no"}</Text>
            </Pressable>
          )}
        </View>
        <Text style={styles.cameraText}>
          {card.recipientName} · tarjeta terminada en {card.scanVerification.last4}
        </Text>
      </View>
      {preview ? (
        <Image source={{ uri: preview }} style={{ flex: 1 }} resizeMode="contain" accessibilityLabel="Foto tomada" />
      ) : (
        // The light stays on instead of blinking, so glare on the ID is seen before the photo.
        // The shutter effect covers the whole app and stays there if the camera closes meanwhile.
        <CameraView ref={camera} style={{ flex: 1 }} enableTorch={flash} animateShutter={false} onCameraReady={() => setReady(true)} />
      )}
      <View style={styles.cameraPanel}>
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <View style={styles.row}>
            <Pressable style={styles.secondaryBtn} onPress={preview ? () => { setPreview(""); setReady(false); } : onCancel}>
              <Text style={styles.btnText}>{preview ? "Repetir" : "Cancelar"}</Text>
            </Pressable>
            <Pressable
              style={[styles.primaryBtn, !preview && !ready && styles.disabled]}
              disabled={!preview && !ready}
              onPress={() => void (preview ? accept() : take())}
            >
              <Text style={styles.btnText}>
                {preview ? (accepted.length ? "Terminar entrega" : "Usar foto") : "Tomar foto"}
              </Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

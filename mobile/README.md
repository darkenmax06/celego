# Celego Entregas (app de los mensajeros)

App para los mensajeros que entregan: fijos con entregas y por entregas. Se
reparte solo como APK.

## Flujo

1. El mensajero entra con su correo y contraseña. Su usuario debe tener un
   mensajero vinculado en **Configuración > Usuarios**.
2. La oficina activa el teléfono en **Flota > App de entregas**.
3. Las tarjetas asignadas llegan solas: al abrir la app y cada minuto mientras
   está abierta. No hay avisos con la app cerrada.
4. **Escanear acuse** lee el código de barras (Code 39 con el número de la
   tarjeta) y abre la cámara para dos fotos: acuse firmado y cédula. Si el código
   no se lee, se busca por nombre o por los últimos 4 y se toca **Entregar**.
5. La entrega se guarda en el teléfono con el lugar y la hora, y se envía cuando
   hay conexión, aunque la app esté cerrada: Android la revisa más o menos cada 15
   minutos. Las fotos se borran del teléfono al llegar a Celego.
6. En Celego, la tarjeta queda como acuse recibido y muestra la pestaña
   **Entrega**.

El teléfono no recibe el número de la tarjeta: solo un hash con sal y los
últimos 4. El código escaneado se compara y se descarta.

## Compilar el APK

Necesita Node 20 o superior, JDK 17 y el SDK de Android. En Windows, copia esta
carpeta a una ruta corta (por ejemplo `C:\ce`): la compilación falla con rutas
largas.

```bash
npm install
export EXPO_PUBLIC_API_URL=https://direccion-publica-de-celego
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
```

El APK queda en `android/app/build/outputs/apk/release/`. Para un Celego de
prueba sin HTTPS agrega `CELEGO_ALLOW_HTTP=1`; desde el emulador, la PC es
`http://10.0.2.2:3800`.

**Antes de repartirla:** el proyecto generado firma con una clave de prueba
pública. Hace falta una clave propia con respaldo.

# Celego MDM (Android)

App que controla los teléfonos de la empresa que llevan los mensajeros fijos.
Aplica lo que se define en **Flota > Teléfonos gestionados** y reporta la
ubicación en el horario de rastreo. El contrato con el servidor está en
[docs/mdm-api.md](../docs/mdm-api.md).

**Estado: piloto.** Probada en un emulador con Android 14 y en un moto e22i con
Android 12.

## Probar en el emulador

Desde esta carpeta:

```powershell
powershell -ExecutionPolicy Bypass -File .\emulador.ps1
```

Con `-Reset` borra el emulador y empieza de cero.

1. En Celego (`http://localhost:3800`), **Mensajeros > Nuevo mensajero**: crea
   uno de prueba con tipo **Fijo sin entregas**.
2. **Flota > Agregar teléfono**: elige ese mensajero.
3. **Gestionar**: marca **Permitir depuración USB** y guarda. Sin eso, el script
   deja de poder hablar con el emulador al enrolarlo.
4. **Generar código de enrolamiento** y copiarlo.
5. En el emulador, app **Celego MDM**: deja `http://10.0.2.2:3800`, pega el
   código y toca **Enrolar**.

Los cambios del panel llegan en alrededor de un minuto dentro del horario de
rastreo, y hasta en 15 minutos fuera de él. **Sincronizar** los trae al momento.

| Prueba | Resultado esperado |
|---|---|
| Ajustes > Ubicación, modo avión o red móvil | Android avisa que está bloqueado |
| Solo apps permitidas, con Maps marcada | YouTube y Chrome no abren |
| Modo kiosko | Solo se ven las apps permitidas; inicio, atrás y recientes no salen |
| Reiniciar en kiosko | Vuelve al kiosko solo |
| Bloquear pantalla | La pantalla se apaga |
| Sin red unos minutos | Las ubicaciones llegan al volver la red |
| Liberar | Se quitan todas las restricciones |

El aviso "Sin bloqueo de pantalla" desaparece al poner un PIN. Ponlo antes de
activar el kiosko, porque dentro no se puede entrar a Ajustes.

## Programa para la tienda

`instalador/` tiene un programa de Windows que hace todo lo de la sección siguiente
con un botón. Para armar la carpeta y su zip en `output/`:

```bash
./gradlew assembleRelease
node instalador/empaquetar.mjs https://servidor-de-celego [app-mdm.apk] [app-entregas.apk]
```

La app de entregas sale por defecto de `output/celego-entregas.apk`, compilada sin
`CELEGO_ALLOW_HTTP` (ver `mobile/README.md`).

La oficina crea el teléfono en **Flota** y le da a la tienda el código, que vence en
24 horas. La tienda descomprime el zip, abre `Configurar telefono.exe`, conecta el
teléfono y pega el código. La carpeta no lleva usuarios ni contraseñas. El programa
no está firmado: Windows puede avisar la primera vez, y el Control inteligente de
aplicaciones puede bloquearlo.

El script firma las dos apps con la clave de Celego, que vive fuera del repositorio
(`Documentos/Celego firma`, o la carpeta de `CELEGO_FIRMA`). Guarda una copia en otro
lugar: un teléfono configurado solo acepta actualizaciones con esa firma, y perderla
obliga a restablecerlo.

## Enrolar un teléfono real

Usa un teléfono que se pueda borrar.

1. Restablece el teléfono de fábrica y no agregues ninguna cuenta.
2. Activa la depuración USB y conéctalo.
3. Si el mensajero entrega, instala primero la app de entregas.
4. Instala la app, hazla dueña del dispositivo y evita que el ahorro de batería
   la detenga:

```bash
adb install -t app/build/outputs/apk/debug/app-debug.apk
adb shell dpm set-device-owner com.celego.mdm/.AdminReceiver
adb shell dumpsys deviceidle whitelist +com.celego.mdm
adb shell pm grant com.celego.mdm android.permission.WRITE_SECURE_SETTINGS
```

5. Enrólalo desde la app, como en el emulador. La versión de prueba acepta HTTP
   en la red local; la definitiva exige HTTPS.

## Compilar

Necesita JDK 17 o superior y el SDK de Android (plataforma 34). Indica el SDK en
`local.properties` (`sdk.dir=...`).

```bash
export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"
./gradlew testDebugUnitTest lintDebug assembleDebug
```

## Límites conocidos

- Falta probar otras marcas, el borrado remoto y un día completo con el ahorro de
  batería.
- En Android 12 o anterior, el panel que se desliza desde arriba permite apagar los
  datos móviles aunque estén restringidos. La app quita de ahí los botones de
  Internet, modo avión y zona Wi-Fi, y los vuelve a quitar si alguien los agrega.
  Para eso necesita el permiso `WRITE_SECURE_SETTINGS`, que se da una vez por cable.
  Sin él, la app cierra el panel entero, y con él las notificaciones.
- Play Store no se puede bloquear. Una app instalada que no esté permitida se
  bloquea a los pocos segundos.
- Nada impide sacar el SIM ni que se agote la batería.
- La app no se actualiza a distancia todavía.
- Se firma con la clave de prueba de la PC que compila. Antes de repartirla hace
  falta una clave propia con respaldo: el teléfono solo acepta actualizaciones
  firmadas con la misma.

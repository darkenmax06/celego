// Compila el programa de la tienda, firma las dos apps y arma su zip en output/.
// La firma (celego.jks y clave.txt) se busca en CELEGO_FIRMA o en Documentos/Celego firma.
//   node empaquetar.mjs https://servidor [app-mdm.apk] [app-entregas.apk]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const [
  server,
  mdm = join(repo, "mdm-android/app/build/outputs/apk/release/app-release-unsigned.apk"),
  deliveries = join(repo, "output/celego-entregas.apk"),
] = process.argv.slice(2);
if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(server ?? "")) throw new Error("Falta la dirección de Celego, por ejemplo https://servidor");

const keys = process.env.CELEGO_FIRMA ?? join(homedir(), "Documents", "Celego firma");
if (!existsSync(join(keys, "celego.jks"))) throw new Error(`No está la firma de Celego en ${keys}`);

const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Android/Sdk");
const tools = join(sdk, "platform-tools");
const target = join(here, "build", "Celego configurar telefono");
const zip = join(repo, "output", `${basename(target)}.zip`);
mkdirSync(join(target, "adb"), { recursive: true });
mkdirSync(join(target, "apps"), { recursive: true });
execFileSync(join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), [
  "/nologo", "/target:winexe", "/codepage:65001", "/warnaserror",
  "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
  `/out:${join(target, "Configurar telefono.exe")}`, join(here, "Configurar.cs"),
], { stdio: "inherit" });
for (const file of ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt"]) copyFileSync(join(tools, file), join(target, "adb", file));
const java = join(process.env.JAVA_HOME ?? "C:/Program Files/Android/Android Studio/jbr", "bin/java.exe");
const sign = (apk, alias, name) => execFileSync(java, [
  "-jar", join(sdk, "build-tools/36.0.0/lib/apksigner.jar"), "sign", "--ks", join(keys, "celego.jks"), "--ks-key-alias", alias,
  "--ks-pass", `file:${join(keys, "clave.txt")}`, "--v4-signing-enabled", "false", "--out", join(target, "apps", name), apk,
], { stdio: "inherit" });
sign(mdm, "mdm", "celego-mdm.apk");
sign(deliveries, "entregas", "celego-entregas.apk");
writeFileSync(join(target, "servidor.txt"), server);
// Windows' own tar writes zip files; the one from Git does not.
execFileSync(join(process.env.WINDIR, "System32/tar.exe"), ["-a", "-c", "-f", zip, "-C", dirname(target), basename(target)]);
console.log(`Listo: ${zip}`);

// Compila el programa de la tienda y arma su carpeta y su zip en output/.
//   node empaquetar.mjs https://servidor [app-mdm.apk] [app-entregas.apk]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const [
  server,
  mdm = join(repo, "mdm-android/app/build/outputs/apk/debug/app-debug.apk"),
  deliveries = join(repo, "output/celego-entregas-prueba.apk"),
] = process.argv.slice(2);
if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(server ?? "")) throw new Error("Falta la dirección de Celego, por ejemplo https://servidor");

const tools = join(process.env.ANDROID_HOME ?? join(homedir(), "Android/Sdk"), "platform-tools");
const target = join(repo, "output", "Celego configurar telefono");
mkdirSync(join(target, "adb"), { recursive: true });
mkdirSync(join(target, "apps"), { recursive: true });
execFileSync(join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), [
  "/nologo", "/target:winexe", "/codepage:65001", "/warnaserror",
  "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
  `/out:${join(target, "Configurar telefono.exe")}`, join(here, "Configurar.cs"),
], { stdio: "inherit" });
for (const file of ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt"]) copyFileSync(join(tools, file), join(target, "adb", file));
copyFileSync(mdm, join(target, "apps", "celego-mdm.apk"));
copyFileSync(deliveries, join(target, "apps", "celego-entregas.apk"));
writeFileSync(join(target, "servidor.txt"), server);
// Windows' own tar writes zip files; the one from Git does not.
execFileSync(join(process.env.WINDIR, "System32/tar.exe"), ["-a", "-c", "-f", `${target}.zip`, "-C", dirname(target), basename(target)]);
console.log(`Listo: ${target}.zip`);

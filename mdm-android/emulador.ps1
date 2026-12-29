# Deja el emulador "celego_mdm" encendido, con la app instalada y lista para enrolar.
#   .\emulador.ps1          conserva lo que ya tenga el emulador
#   .\emulador.ps1 -Reset   lo borra y empieza de cero
param([switch]$Reset)

# adb escribe avisos en stderr; el resultado se comprueba en cada paso.
$ErrorActionPreference = 'Continue'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:USERPROFILE\Android\Sdk" }
$adb = "$sdk\platform-tools\adb.exe"
$serial = 'emulator-5554'
$apk = "$PSScriptRoot\app\build\outputs\apk\debug\app-debug.apk"
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk

if (-not (Test-Path $apk)) { Write-Host 'Falta la app. Compilala primero (ver README.md).'; exit 1 }
$running = (& $adb devices) -match $serial
if ($running) {
    $name = (& $adb -s $serial emu avd name | Select-Object -First 1)
    if ($name -ne 'celego_mdm') { Write-Host "Cierra primero el otro emulador ($name)."; exit 1 }
}
if ($running -and $Reset) {
    & $adb -s $serial emu kill | Out-Null
    while ((& $adb devices) -match $serial) { Start-Sleep 2 }
    Start-Sleep 5
    $running = $false
}
if (-not $running) {
    $options = @('-avd', 'celego_mdm', '-port', '5554', '-no-snapshot', '-no-audio', '-no-boot-anim')
    if ($Reset) { $options += '-wipe-data' }
    Start-Process "$sdk\emulator\emulator.exe" $options -WindowStyle Hidden
}

Write-Host 'Encendiendo Android (de 2 a 4 minutos)...'
$limit = (Get-Date).AddMinutes(10)
while ("$(& $adb -s $serial shell getprop sys.boot_completed 2>$null)".Trim() -ne '1') {
    if ((Get-Date) -gt $limit) { Write-Host 'Android no termino de encender.'; exit 1 }
    Start-Sleep 5
}

$installed = & $adb -s $serial install -r -t $apk 2>&1
if ("$installed" -notmatch 'Success') { Write-Host "No se pudo instalar: $installed"; exit 1 }
# Recien encendido, Android rechaza el cambio durante unos segundos.
for ($i = 0; $i -lt 20; $i++) {
    if ("$(& $adb -s $serial shell dpm list-owners)" -match 'com.celego.mdm') { break }
    & $adb -s $serial shell dpm set-device-owner com.celego.mdm/.AdminReceiver 2>&1 | Out-Null
    Start-Sleep 3
}
if ("$(& $adb -s $serial shell dpm list-owners)" -notmatch 'com.celego.mdm') {
    Write-Host 'No se pudo activar el control del telefono. Prueba con: .\emulador.ps1 -Reset'
    exit 1
}
& $adb -s $serial shell dumpsys deviceidle whitelist +com.celego.mdm | Out-Null
& $adb -s $serial emu geo fix -69.9312 18.4861 | Out-Null
& $adb -s $serial shell am start -n com.celego.mdm/.StatusActivity | Out-Null
Write-Host 'Listo: la app Celego MDM esta abierta en el emulador.'

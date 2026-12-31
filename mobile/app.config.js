// Only for a test Celego without HTTPS: CELEGO_ALLOW_HTTP=1 when building.
const allowHttp = process.env.CELEGO_ALLOW_HTTP === "1";

module.exports = {
  expo: {
    name: "Celego Entregas",
    slug: "celego-mensajeros",
    version: "0.2.1",
    orientation: "portrait",
    assetBundlePatterns: ["**/*"],
    android: {
      package: "com.celego.mensajeros",
      versionCode: 2,
      allowBackup: false,
      // Added by default by the libraries; the app does not use them.
      blockedPermissions: [
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.VIBRATE",
      ],
    },
    ios: {
      bundleIdentifier: "com.celego.mensajeros",
      supportsTablet: false,
      infoPlist: {
        // The app only uses the encryption built into iOS (HTTPS).
        ITSAppUsesNonExemptEncryption: false,
        ...(allowHttp && { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } }),
      },
    },
    plugins: [
      "expo-background-task",
      [
        "expo-camera",
        {
          cameraPermission: "Celego usa la cámara para escanear el acuse y fotografiar la entrega.",
          recordAudioAndroid: false,
        },
      ],
      [
        "expo-location",
        { locationWhenInUsePermission: "Celego guarda dónde se hizo cada entrega." },
      ],
      ["expo-build-properties", { android: { usesCleartextTraffic: allowHttp } }],
    ],
    extra: { eas: { projectId: "4dfef046-736a-41d6-83c5-c2b6124a2ceb" } },
  },
};

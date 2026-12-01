import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  appId: process.env.LK_APP_ID ?? "ai.harness.remote",
  appName: process.env.LK_APP_NAME ?? "Harness Remote",
  webDir: "dist",
  // Opt-in diagnostic builds only; never expose the WebView of ordinary signed APKs.
  android: {
    webContentsDebuggingEnabled: process.env.LK_APP_ID === "ai.harness.remote.lk" && process.env.LK_WEBVIEW_DEBUG === "1"
  },
  server: {
    androidScheme: "http",
    cleartext: true
  }
}

export default config

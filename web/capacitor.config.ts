import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  appId: process.env.LK_APP_ID ?? "ai.harness.remote",
  appName: process.env.LK_APP_NAME ?? "Harness Remote",
  webDir: "dist",
  server: {
    androidScheme: "http",
    cleartext: true
  }
}

export default config

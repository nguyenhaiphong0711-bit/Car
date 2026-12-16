import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5173",
    headless: true,
    launchOptions: {
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
        : {}),
      args: ["--no-sandbox"],
    },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev --prefix ..",
    url: "http://127.0.0.1:5173",
    reuseExistingServer: false,
    env: {
      CLIENT_ORIGIN: "http://127.0.0.1:5173",
      MQTT_ENABLED: "false",
      PORT: "3001",
    },
    timeout: 30000,
  },
});

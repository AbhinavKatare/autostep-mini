import { defineConfig, devices } from "@playwright/test";

const WEB_PORT = 3100;
const API_PORT = 4010;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
const API_URL = `http://127.0.0.1:${API_PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 30_000
  },
  reporter: "list",
  use: {
    baseURL: WEB_URL,
    trace: "on-first-retry",
    viewport: { width: 1440, height: 900 }
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ],
  webServer: [
    {
      command: "node e2e/start-e2e-api.mjs",
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        E2E_API_PORT: String(API_PORT),
        E2E_WEB_ORIGIN: `${WEB_URL},http://localhost:${WEB_PORT}`
      }
    },
    {
      command: `pnpm exec next dev -H 127.0.0.1 -p ${WEB_PORT}`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_DIST_DIR: ".next-e2e",
        API_INTERNAL_URL: API_URL,
        NEXT_PUBLIC_API_URL: API_URL
      }
    }
  ]
});

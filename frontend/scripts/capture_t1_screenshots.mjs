import { preview } from "vite";
import { chromium } from "@playwright/test";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(path.resolve(__dirname, ".."));

const outputDir = path.resolve(__dirname, "../../docs/screenshots/index-protection");
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

const mockStatusHealthy = {
  status: "healthy",
  vault_id: "v-8821-fa02",
  caption_privacy: "readable",
  last_checkpoint_at: new Date(Date.now() - 3600000 * 4).toISOString(), // 4 hours ago
  last_checkpoint_msg_id: 1542,
  pending_caption_updates: 0,
  total_files: 842,
  total_folders: 14,
};

const mockBackfillPreview = {
  native_files_count: 842,
  imported_files_count: 120,
  estimated_minutes: 43,
  estimated_minutes_with_imported: 49,
  active_job: null,
};

const mockBackfillRunning = {
  native_files_count: 842,
  imported_files_count: 120,
  estimated_minutes: 25,
  estimated_minutes_with_imported: 31,
  active_job: {
    id: "backfill_user_1",
    status: "running",
    progress: 342,
    total: 842,
  },
};

const mockDrillReport = {
  files_matched: 842,
  files_match_pct: 100,
  folders_matched: 14,
  folders_match_pct: 100,
  mismatching_hashes: 0,
  is_fully_recoverable: true,
  drift_files: [],
};

async function setupRoutes(page, statusOverride = mockStatusHealthy, backfillOverride = mockBackfillPreview) {
  await page.route("**/api/vault/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(statusOverride),
    });
  });

  await page.route("**/api/vault/backfill-preview*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(backfillOverride),
    });
  });

  await page.route("**/api/vault/test-recovery", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockDrillReport),
    });
  });

  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: 1,
        phone_number: "+919999900001",
        first_name: "TeleVault User",
        storage_channel_id: -1001234567890,
      }),
    });
  });

  await page.route("**/api/events*", async (route) => {
    // Keep SSE open or return empty
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: ": keepalive\n\n" });
  });

  await page.route("**/api/files*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ files: [], total: 0 }) });
  });

  await page.route("**/api/folders*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
  });
}

async function run() {
  console.log("Starting Vite preview server...");
  const vite = await preview({
    preview: { port: 4173 },
    configFile: path.resolve(__dirname, "../vite.config.js"),
  });
  const serverUrl = "http://localhost:4173";
  console.log(`Vite preview running at ${serverUrl}`);

  const browser = await chromium.launch({ headless: true });

  const viewports = [
    { name: "1440", width: 1440, height: 900 },
    { name: "375", width: 375, height: 812 },
  ];

  for (const vp of viewports) {
    for (const theme of ["light", "dark"]) {
      console.log(`Capturing Index Protection on ${vp.name}px (${theme})...`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
      });
      const page = await context.newPage();
      await setupRoutes(page);

      await page.addInitScript(({ currentTheme }) => {
        localStorage.setItem("tv_token", "mock-auth-token-valid");
        localStorage.setItem("token", "mock-auth-token-valid");
        localStorage.setItem("tv_theme", currentTheme);
      }, { currentTheme: theme });

      await page.goto(`${serverUrl}/settings/backup`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("text=Index Protection & Self-Healing", { timeout: 10000 });
      await page.waitForTimeout(400);

      if (theme === "dark") {
        await page.evaluate(() => document.documentElement.classList.add("dark"));
      }

      // Scroll to Index Protection Card
      const card = page.locator("text=Index Protection & Self-Healing").first();
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);

      const filePath = path.join(outputDir, `index-protection-${vp.name}-${theme}.png`);
      await page.screenshot({ path: filePath });
      console.log(`Saved: ${filePath}`);
      await context.close();
    }
  }

  // Capture Backfill Active State (1440 light)
  console.log("Capturing Backfill Active state...");
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setupRoutes(page, mockStatusHealthy, mockBackfillRunning);

    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock-auth-token-valid");
      localStorage.setItem("token", "mock-auth-token-valid");
      localStorage.setItem("tv_theme", "light");
    });

    await page.goto(`${serverUrl}/settings/backup`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=Index Protection & Self-Healing", { timeout: 10000 });
    await page.waitForTimeout(400);

    const card = page.locator("text=Index Protection & Self-Healing").first();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    const filePath = path.join(outputDir, "index-protection-backfill-active.png");
    await page.screenshot({ path: filePath });
    console.log(`Saved: ${filePath}`);
    await context.close();
  }

  // Capture Recovery Drill Modal (1440 light)
  console.log("Capturing Recovery Drill Modal...");
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setupRoutes(page);

    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock-auth-token-valid");
      localStorage.setItem("token", "mock-auth-token-valid");
      localStorage.setItem("tv_theme", "light");
    });

    await page.goto(`${serverUrl}/settings/backup`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=Index Protection & Self-Healing", { timeout: 10000 });
    await page.waitForTimeout(400);

    const drillBtn = page.locator("button:has-text('Test recovery')");
    await drillBtn.click();
    await page.waitForTimeout(600); // Wait for modal animation

    const filePath = path.join(outputDir, "index-protection-drill-modal.png");
    await page.screenshot({ path: filePath });
    console.log(`Saved: ${filePath}`);
    await context.close();
  }

  // Capture Rebuild Confirmation Modal with Typed "REBUILD" (1440 light)
  console.log("Capturing Rebuild Modal with typed confirmation...");
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setupRoutes(page);

    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock-auth-token-valid");
      localStorage.setItem("token", "mock-auth-token-valid");
      localStorage.setItem("tv_theme", "light");
    });

    await page.goto(`${serverUrl}/settings/backup`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=Index Protection & Self-Healing", { timeout: 10000 });
    await page.waitForTimeout(400);

    const rebuildBtn = page.locator("button:has-text('Rebuild from Telegram')");
    await rebuildBtn.click();
    await page.waitForTimeout(400);

    // Uncheck dry-run mode to trigger destructive typed confirmation
    const dryRunCheckbox = page.locator("input[type='checkbox']");
    if (await dryRunCheckbox.count() > 0) {
      await dryRunCheckbox.first().uncheck();
      await page.waitForTimeout(200);
    }

    // Fill in the typed confirmation input "REBUILD"
    const confirmInput = page.locator("input[placeholder*='REBUILD']");
    if (await confirmInput.count() > 0) {
      await confirmInput.first().fill("REBUILD");
      await page.waitForTimeout(200);
    }

    const filePath = path.join(outputDir, "index-protection-rebuild-modal.png");
    await page.screenshot({ path: filePath });
    console.log(`Saved: ${filePath}`);
    await context.close();
  }

  await browser.close();
  await vite.close();
  console.log("\nALL UI SCREENSHOTS CAPTURED SUCCESSFULLY!");
}

run().catch((err) => {
  console.error("Error capturing screenshots:", err);
  process.exit(1);
});

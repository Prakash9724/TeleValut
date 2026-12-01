import { preview } from "vite";
import { chromium } from "@playwright/test";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(path.resolve(__dirname, ".."));

const outputDir = path.resolve(__dirname, "../../docs/screenshots/photos");
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

// Sample media dataset
const today = new Date();
const todayIso = today.toISOString();
const yesterday = new Date(today);
yesterday.setDate(yesterday.getDate() - 1);
const yesterdayIso = yesterday.toISOString();
const lastYear = new Date(today);
lastYear.setFullYear(lastYear.getFullYear() - 1);
const lastYearIso = lastYear.toISOString();

const mockFiles = [
  // Today items
  {
    id: "img-1",
    name: "Golden_Gate_Sunset.jpg",
    mime_type: "image/jpeg",
    size: 2450000,
    width: 1920,
    height: 1080,
    aspect_ratio: 1.777,
    dominant_color: "#E29578",
    blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
    taken_at: todayIso,
    created_at: todayIso,
  },
  {
    id: "img-2",
    name: "Architectural_Facade.jpg",
    mime_type: "image/jpeg",
    size: 1840000,
    width: 800,
    height: 1200,
    aspect_ratio: 0.666,
    dominant_color: "#83C5BE",
    blurhash: "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.",
    taken_at: todayIso,
    created_at: todayIso,
  },
  {
    id: "vid-1",
    name: "Coastal_Highway_Drive.mp4",
    mime_type: "video/mp4",
    size: 15400000,
    width: 1920,
    height: 1080,
    aspect_ratio: 1.777,
    duration_seconds: 142,
    dominant_color: "#006D77",
    blurhash: "L25#bxV@00V?t7ofaej[00fQ_3j[",
    taken_at: todayIso,
    created_at: todayIso,
  },
  {
    id: "img-3",
    name: "Studio_Portrait.jpg",
    mime_type: "image/jpeg",
    size: 3120000,
    width: 1200,
    height: 800,
    aspect_ratio: 1.5,
    dominant_color: "#FFDDD2",
    blurhash: "LlMFn=s:t8oJ_NozbHj[WBWBayay",
    taken_at: todayIso,
    created_at: todayIso,
  },

  // Yesterday items
  {
    id: "img-4",
    name: "Alpine_Summit_Peak.jpg",
    mime_type: "image/jpeg",
    size: 4200000,
    width: 1600,
    height: 900,
    aspect_ratio: 1.777,
    dominant_color: "#4A5568",
    blurhash: "L8BfVjoffQof~qj[fQof00ayfQof",
    taken_at: yesterdayIso,
    created_at: yesterdayIso,
  },
  {
    id: "img-5",
    name: "Forest_Canopy_Mist.jpg",
    mime_type: "image/jpeg",
    size: 2900000,
    width: 900,
    height: 1200,
    aspect_ratio: 0.75,
    dominant_color: "#2D3748",
    blurhash: "L2B#b$of00ay~qj[fQof00fQ_3j[",
    taken_at: yesterdayIso,
    created_at: yesterdayIso,
  },
  {
    id: "vid-2",
    name: "Waterfall_Mist.mp4",
    mime_type: "video/mp4",
    size: 22100000,
    width: 1080,
    height: 1920,
    aspect_ratio: 0.5625,
    duration_seconds: 48,
    dominant_color: "#2B6CB0",
    blurhash: "L15#bxV@00V?t7ofaej[00fQ_3j[",
    taken_at: yesterdayIso,
    created_at: yesterdayIso,
  },
  {
    id: "img-6",
    name: "Desert_Dunes_Sunset.jpg",
    mime_type: "image/jpeg",
    size: 3800000,
    width: 1400,
    height: 900,
    aspect_ratio: 1.555,
    dominant_color: "#DD6B20",
    blurhash: "L8G+y^of00ay_3j[fQof00fQ_3j[",
    taken_at: yesterdayIso,
    created_at: yesterdayIso,
  },

  // Previous year items ("On This Day")
  {
    id: "img-7",
    name: "Anniversary_Dinner.jpg",
    mime_type: "image/jpeg",
    size: 2100000,
    width: 1200,
    height: 900,
    aspect_ratio: 1.333,
    dominant_color: "#C53030",
    blurhash: "LBF5]+Yk^6#M@-5c,1J5@[or[Q6.",
    taken_at: lastYearIso,
    created_at: lastYearIso,
  },
  {
    id: "img-8",
    name: "Lake_Reflections.jpg",
    mime_type: "image/jpeg",
    size: 3400000,
    width: 1600,
    height: 1000,
    aspect_ratio: 1.6,
    dominant_color: "#319795",
    blurhash: "L5BfVjoffQof~qj[fQof00ayfQof",
    taken_at: lastYearIso,
    created_at: lastYearIso,
  },
];

function getThumbnailSvgBuffer(fileId) {
  const file = mockFiles.find((f) => f.id === fileId) || mockFiles[0];
  const color = file?.dominant_color || "#3182ce";
  const name = (file?.name || "Photo").replace(/_/g, " ").replace(/\.[^/.]+$/, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
    <defs>
      <linearGradient id="g_${file?.id || 'def'}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${color}" />
        <stop offset="100%" stop-color="#1B2433" stop-opacity="0.8" />
      </linearGradient>
    </defs>
    <rect width="800" height="600" fill="url(#g_${file?.id || 'def'})" />
    <circle cx="400" cy="240" r="80" fill="rgba(255,255,255,0.18)" />
    <path d="M 120 500 L 300 270 L 450 420 L 560 300 L 720 500 Z" fill="rgba(0,0,0,0.2)" />
    <text x="400" y="545" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="24" fill="rgba(255,255,255,0.92)" text-anchor="middle" font-weight="600">${name}</text>
  </svg>`;
  return Buffer.from(svg);
}

function setupApiRoutes(page, files = mockFiles) {
  return page.route("**/api/**", (route) => {
    const url = route.request().url();

    if (url.includes("/auth/me")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: 1,
          phone_number: "+1 555-0199",
          first_name: "Alex",
          is_premium: true,
        }),
      });
    }

    if (url.includes("/thumbnail")) {
      const match = url.match(/\/files\/([^/?]+)\/thumbnail/);
      const fileId = match ? match[1] : null;
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: getThumbnailSvgBuffer(fileId),
      });
    }

    if (url.includes("/photos")) {
      if (url.includes("onThisDay=true")) {
        const onThisDay = files.filter((f) => f.id === "img-7" || f.id === "img-8");
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ files: onThisDay }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ files }),
      });
    }

    if (url.includes("/folders")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { id: "f1", name: "Camera Roll" },
          { id: "f2", name: "Vacation 2026" },
        ]),
      });
    }

    if (url.includes("/files")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ files, total: files.length }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });
}

async function run() {
  console.log("Starting Vite preview server...");
  const vite = await preview({
    preview: { port: 5199, host: "127.0.0.1" },
  });
  const serverUrl = "http://127.0.0.1:5199";

  console.log("Launching Playwright Chromium...");
  const browser = await chromium.launch({ headless: true });

  const viewports = [
    { name: "1440", width: 1440, height: 900 },
    { name: "768", width: 768, height: 1024 },
    { name: "375", width: 375, height: 812 },
  ];

  const themes = ["light", "dark"];

  for (const theme of themes) {
    for (const vp of viewports) {
      console.log(`Capturing ${theme} mode at width ${vp.name}...`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });

      const page = await context.newPage();

      const consoleErrors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });

      await setupApiRoutes(page, mockFiles);

      await page.addInitScript(
        ({ currentTheme }) => {
          localStorage.setItem("tv_token", "mock-auth-token-valid");
          localStorage.setItem("token", "mock-auth-token-valid");
          localStorage.setItem("tv_theme", currentTheme);
          if (currentTheme === "dark") {
            document.documentElement.classList.add("dark");
          } else {
            document.documentElement.classList.remove("dark");
          }
        },
        { currentTheme: theme }
      );

      await page.goto(`${serverUrl}/photos`, { waitUntil: "networkidle" });
      await page.waitForSelector("h1:has-text('Photos')", { timeout: 5000 });
      await page.waitForTimeout(600);

      if (theme === "dark") {
        await page.evaluate(() => document.documentElement.classList.add("dark"));
      }

      console.log(`Page URL: ${page.url()}`);

      const screenshotFile = path.join(
        outputDir,
        `photos-${vp.name}-${theme}.png`
      );
      await page.screenshot({ path: screenshotFile, fullPage: false });
      console.log(`Saved screenshot: ${screenshotFile}`);

      if (consoleErrors.length > 0) {
        console.warn(`Console errors on ${theme} ${vp.name}:`, consoleErrors);
      }

      await context.close();
    }
  }

  // Also capture the "View" popover open state in 1440 light
  console.log("Capturing View popover on 1440 light...");
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setupApiRoutes(page, mockFiles);
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock-auth-token-valid");
      localStorage.setItem("token", "mock-auth-token-valid");
      localStorage.setItem("tv_theme", "light");
    });
    await page.goto(`${serverUrl}/photos`, { waitUntil: "networkidle" });
    await page.waitForSelector("h1:has-text('Photos')", { timeout: 5000 });
    await page.waitForTimeout(400);

    const viewButton = page.locator("button:has-text('View')");
    await viewButton.click();
    await page.waitForTimeout(200);

    const popoverScreenshot = path.join(outputDir, "photos-1440-view-popover.png");
    await page.screenshot({ path: popoverScreenshot });
    console.log(`Saved screenshot: ${popoverScreenshot}`);
    await context.close();
  }

  // Also capture Empty State
  console.log("Capturing Empty state on 1440 light...");
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setupApiRoutes(page, []);
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock-auth-token-valid");
      localStorage.setItem("token", "mock-auth-token-valid");
      localStorage.setItem("tv_theme", "light");
    });
    await page.goto(`${serverUrl}/photos`, { waitUntil: "networkidle" });
    await page.waitForSelector("h1:has-text('Photos')", { timeout: 5000 });
    await page.waitForTimeout(400);

    const emptyScreenshot = path.join(outputDir, "photos-1440-empty-state.png");
    await page.screenshot({ path: emptyScreenshot });
    console.log(`Saved screenshot: ${emptyScreenshot}`);
    await context.close();
  }

  await browser.close();
  await vite.close();
  console.log("All screenshots captured successfully!");
}

run().catch((err) => {
  console.error("Error capturing screenshots:", err);
  process.exit(1);
});

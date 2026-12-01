import { test, expect } from "@playwright/test";

test.describe("Diagnose Photos Page Thumbnails", () => {
  test("inspects network thumbnail requests and console logs", async ({ page }) => {
    const requests = new Map();
    const networkLogs = [];
    const consoleLogs = [];
    const pageErrors = [];

    page.on("console", (msg) => {
      consoleLogs.push({ type: msg.type(), text: msg.text() });
    });

    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/thumbnail") || url.includes("/photos") || req.resourceType() === "image") {
        requests.set(req, {
          url,
          method: req.method(),
          startTime: Date.now(),
          resourceType: req.resourceType(),
        });
      }
    });

    page.on("response", (res) => {
      const req = res.request();
      if (requests.has(req)) {
        const info = requests.get(req);
        const duration = Date.now() - info.startTime;
        networkLogs.push({
          url: info.url,
          status: res.status(),
          statusText: res.statusText(),
          durationMs: duration,
          cancelled: false,
          headers: res.headers(),
        });
        requests.delete(req);
      }
    });

    page.on("requestfailed", (req) => {
      if (requests.has(req)) {
        const info = requests.get(req);
        const duration = Date.now() - info.startTime;
        networkLogs.push({
          url: info.url,
          status: "FAILED",
          statusText: req.failure()?.errorText || "Cancelled/Aborted",
          durationMs: duration,
          cancelled: true,
          headers: {},
        });
        requests.delete(req);
      }
    });

    // Provide test auth in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_for_diagnose");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "Diagnostic",
          username: "prakash",
          is_premium: true,
        })
      );
    });

    // Mock /api/auth/me so app-shell loads
    await page.route("**/api/auth/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: 1,
          phone_number: "+919876543210",
          first_name: "Diagnostic",
          username: "prakash",
          is_premium: true,
        }),
      });
    });

    // Mock photos endpoint only for API calls
    await page.route("**/photos*", async (route) => {
      if (!route.request().url().includes("/api/")) {
        return route.continue();
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          files: [
            {
              id: "diag-ready-1",
              name: "sunset.jpg",
              size: 2048576,
              mime_type: "image/jpeg",
              thumbnail_status: "ready",
              width: 1920,
              height: 1080,
              aspect_ratio: 1.77,
              dominant_color: "#c27ba0",
              blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
              taken_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
            },
            {
              id: "diag-pending-2",
              name: "document.png",
              size: 1048576,
              mime_type: "image/png",
              thumbnail_status: "pending",
              width: 1200,
              height: 800,
              aspect_ratio: 1.5,
              dominant_color: "#4a86e8",
              blurhash: null,
              taken_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
            },
            {
              id: "diag-failed-3",
              name: "drone.mp4",
              size: 15728640,
              mime_type: "video/mp4",
              thumbnail_status: "failed",
              width: 1920,
              height: 1080,
              aspect_ratio: 1.77,
              dominant_color: "#333333",
              blurhash: null,
              taken_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
            },
          ],
          total: 3,
          has_more: false,
        }),
      });
    });

    // Mock thumbnail responses
    await page.route("**/files/diag-ready-1/thumbnail*", async (route) => {
      const pixel = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64"
      );
      await route.fulfill({
        status: 200,
        contentType: "image/webp",
        headers: {
          ETag: '"diag-ready-1-md"',
          "Cache-Control": "private, max-age=31536000, immutable",
        },
        body: pixel,
      });
    });

    await page.route("**/files/diag-pending-2/thumbnail*", async (route) => {
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        headers: {
          "X-Thumb-Status": "pending",
          "Retry-After": "2",
        },
        body: JSON.stringify({ status: "pending", retry_after_seconds: 2 }),
      });
    });

    await page.route("**/files/diag-failed-3/thumbnail*", async (route) => {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Thumbnail not found" }),
      });
    });

    // Navigate to /photos
    await page.goto("/photos");

    // Wait for photos tiles to render
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(1000);

    // Print Diagnostics Table
    console.log("=== PLAYWRIGHT NETWORK THUMBNAIL LOGS ===");
    const thumbLogs = networkLogs.filter((n) => n.url.includes("/thumbnail"));
    console.log(JSON.stringify(thumbLogs, null, 2));

    console.log("=== PLAYWRIGHT CONSOLE WARNINGS/ERRORS ===");
    const warnErrLogs = consoleLogs.filter((c) => c.type === "warning" || c.type === "error");
    console.log(JSON.stringify(warnErrLogs, null, 2));

    console.log("=== PLAYWRIGHT PAGE ERRORS ===");
    console.log(JSON.stringify(pageErrors, null, 2));

    expect(pageErrors.length).toBe(0);
    expect(thumbLogs.length).toBeGreaterThan(0);
  });
});

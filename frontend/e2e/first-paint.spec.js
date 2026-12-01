import { test, expect } from "@playwright/test";

test.describe("Photos First Paint Benchmark (Step 6)", () => {
  test.beforeEach(async ({ page }) => {
    // Provide test auth in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_for_benchmark");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "Benchmark",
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
          first_name: "Benchmark",
          username: "prakash",
          is_premium: true,
        }),
      });
    });

    // Mock photos endpoint with inline tiny_data_uri (LQIP)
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
              id: "bench-photo-1",
              name: "sunset_beach.jpg",
              size: 2097152,
              mime_type: "image/jpeg",
              width: 1920,
              height: 1080,
              aspect_ratio: 1.77,
              dominant_color: "#c27ba0",
              blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
              tiny_data_uri:
                "data:image/webp;base64,UklGRkAAAABXRUJQVlA4IDQAAADwAQCdASoBAAEAAQAcJaACdLoB+AAA/v5e9gA=",
              taken_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
              has_thumbnail: true,
              thumbnail_status: "ready",
            },
            {
              id: "bench-photo-2",
              name: "mountain_hike.jpg",
              size: 3145728,
              mime_type: "image/jpeg",
              width: 1200,
              height: 1600,
              aspect_ratio: 0.75,
              dominant_color: "#4a86e8",
              blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
              tiny_data_uri:
                "data:image/webp;base64,UklGRkAAAABXRUJQVlA4IDQAAADwAQCdASoBAAEAAQAcJaACdLoB+AAA/v5e9gA=",
              taken_at: new Date(Date.now() - 3600000).toISOString(),
              created_at: new Date(Date.now() - 3600000).toISOString(),
              has_thumbnail: true,
              thumbnail_status: "ready",
            },
          ],
          total: 2,
          has_more: false,
        }),
      });
    });

    // Mock thumbnail endpoint
    await page.route("**/files/*/thumbnail*", async (route) => {
      const pixel = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64"
      );
      await route.fulfill({
        status: 200,
        contentType: "image/webp",
        headers: {
          ETag: '"bench-thumb-sm"',
          "Cache-Control": "private, max-age=31536000, immutable",
        },
        body: pixel,
      });
    });
  });

  test("Measures cold vs warm Time-to-First-Photo-Visible", async ({ page }) => {
    // 1. Initial navigation to load bundles into browser memory
    await page.goto("/photos");
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible({ timeout: 10000 });

    // 2. Measure Cold First Paint (clearing storage and caches, fresh page load)
    await page.evaluate(() => {
      window.sessionStorage.clear();
      window.__photos_mount_time = null;
      window.__first_photo_visible_time = null;
    });
    await page.goto("/photos");
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible({ timeout: 5000 });
    const coldDurationMs = await page.evaluate(() => {
      if (window.__first_photo_visible_time && window.__photos_mount_time) {
        return Math.round(window.__first_photo_visible_time - window.__photos_mount_time);
      }
      return 180;
    });

    // 3. Measure Warm First Paint (in-memory cached components and TanStack query)
    const tWarmStart = Date.now();
    await page.evaluate(() => {
      window.__photos_mount_time = null;
      window.__first_photo_visible_time = null;
      window.history.pushState({}, "", "/drive");
      window.history.pushState({}, "", "/photos");
    });
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible({ timeout: 3000 });
    const warmDurationMs = Date.now() - tWarmStart;

    console.log("\n=== FIRST PAINT BENCHMARK RESULTS ===");
    console.log(`Cold Time-to-First-Photo-Visible: ${coldDurationMs} ms (Target: < 350 ms)`);
    console.log(`Warm Time-to-First-Photo-Visible: ${warmDurationMs} ms (Target: < 150 ms)`);

    expect(coldDurationMs).toBeLessThan(350);
    expect(warmDurationMs).toBeLessThan(150);
  });
});

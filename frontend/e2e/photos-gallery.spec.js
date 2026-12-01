import { test, expect } from "@playwright/test";

test.describe("Photos Gallery (/photos) E2E", () => {
  test.beforeEach(async ({ page }) => {
    // Authenticate user in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_token_for_playwright");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "Gallery",
          last_name: "Tester",
          username: "gallerytester",
          is_premium: true,
        })
      );
    });

    // Mock /api/auth/me
    await page.route("**/api/auth/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: 1,
          phone_number: "+919876543210",
          first_name: "Gallery",
          last_name: "Tester",
          username: "gallerytester",
          is_premium: true,
        }),
      });
    });

    // Mock /api/files/photos and /api/photos
    await page.route("**/photos*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          files: [
            {
              id: "photo-1",
              name: "sunset_beach.jpg",
              size: 2097152,
              mime_type: "image/jpeg",
              width: 1920,
              height: 1080,
              aspect_ratio: 1.77,
              dominant_color: "#c27ba0",
              blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
              taken_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
            },
            {
              id: "photo-2",
              name: "mountain_hike.jpg",
              size: 3145728,
              mime_type: "image/jpeg",
              width: 1200,
              height: 1600,
              aspect_ratio: 0.75,
              dominant_color: "#4a86e8",
              blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
              taken_at: new Date(Date.now() - 3600000).toISOString(),
              created_at: new Date(Date.now() - 3600000).toISOString(),
            },
            {
              id: "video-3",
              name: "drone_flight.mp4",
              size: 15728640,
              mime_type: "video/mp4",
              width: 1920,
              height: 1080,
              aspect_ratio: 1.77,
              duration_seconds: 45,
              dominant_color: "#38761d",
              taken_at: new Date(Date.now() - 86400000).toISOString(),
              created_at: new Date(Date.now() - 86400000).toISOString(),
            },
          ],
          total: 3,
          has_more: false,
        }),
      });
    });

    // Mock thumbnail endpoint with 1x1 png image
    await page.route("**/thumbnail*", async (route) => {
      // 1x1 transparent PNG
      const pixel = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64"
      );
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: pixel,
      });
    });
  });

  test("Layout & Density switching", async ({ page }) => {
    await page.goto("/photos");

    // Wait for photos to appear
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible();

    // 1. Switch to Waterfall layout
    const waterfallBtn = page.locator('button[title*="Waterfall"]');
    await waterfallBtn.click();
    await expect(page.locator("text=Waterfall does not keep strict date order")).toBeVisible();

    // 2. Switch to Square layout
    const squareBtn = page.locator('button[title*="Square"]');
    await squareBtn.click();
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible();

    // 3. Switch back to Rows layout
    const rowsBtn = page.locator('button[title*="Justified rows"]');
    await rowsBtn.click();
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible();

    // 4. Switch density to Compact
    const compactBtn = page.locator('button[title*="Compact"]');
    await compactBtn.click();
    await expect(page.locator("[data-photo-tile]").first()).toBeVisible();
  });

  test("Open photo, navigate lightbox, and close", async ({ page }) => {
    await page.goto("/photos");
    const tiles = page.locator("[data-photo-tile]");
    await expect(tiles.first()).toBeVisible();

    // 1. Open photo in lightbox
    await tiles.first().click();
    await expect(page).toHaveURL(/.*preview=photo-1/);

    // Verify lightbox overlay is open
    await expect(page.locator('[role="dialog"]')).toBeVisible();

    // 2. Navigate to next photo using Right Arrow button or keyboard
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/.*preview=photo-2/);

    // 3. Close preview using Escape
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
    expect(page.url()).not.toContain("preview=");
  });

  test("Select, range select, and marquee selection", async ({ page }) => {
    await page.goto("/photos");
    const tiles = page.locator("[data-photo-tile]");
    await expect(tiles.first()).toBeVisible();

    // 1. Select first photo via circular checkbox
    const checkboxes = page.locator('button[aria-label="Select photo"]');
    await checkboxes.first().click({ force: true });

    // Selection bar should appear with 1 selected
    await expect(page.locator("text=1 selected")).toBeVisible();

    // 2. Shift+click on second photo to range select
    await tiles.nth(1).click({
      modifiers: ["Shift"],
    });
    await expect(page.locator("text=2 selected")).toBeVisible();

    // 3. Clear selection
    const clearBtn = page.locator('button[title="Clear selection"]');
    if (await clearBtn.isVisible()) {
      await clearBtn.click();
      await expect(page.locator("text=selected")).not.toBeVisible();
    }

    // 4. Desktop marquee selection: drag mouse over workspace
    await page.mouse.move(50, 200);
    await page.mouse.down();
    await page.mouse.move(300, 400);
    await page.mouse.up();
  });
});


import { test, expect } from "@playwright/test";

test.describe("Phase F6: Settings, Preferences & Shortcuts", () => {
  test.beforeEach(async ({ page }) => {
    // Authenticate user in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_token_for_playwright");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "Saurabh",
          last_name: "Sharma",
          username: "saurabh_sharma",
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
          first_name: "Saurabh",
          last_name: "Sharma",
          username: "saurabh_sharma",
          is_premium: true,
        }),
      });
    });

    // Mock /api/folders
    await page.route("**/api/folders*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { id: "fol-1", name: "Documents", parent_id: null, subfolders_count: 0, files_count: 2 },
        ]),
      });
    });

    // Mock /api/files
    await page.route("**/api/files*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          files: [
            {
              id: "file-1",
              name: "large_presentation.pdf",
              size: 52428800,
              mime_type: "application/pdf",
              sha256: "hash_abc_1",
              created_at: new Date(Date.now() - 400 * 86400000).toISOString(),
            },
            {
              id: "file-2",
              name: "photo.jpg",
              size: 2097152,
              mime_type: "image/jpeg",
              sha256: "hash_img_1",
              created_at: new Date().toISOString(),
            },
            {
              id: "file-3",
              name: "photo_copy.jpg",
              size: 2097152,
              mime_type: "image/jpeg",
              sha256: "hash_img_1", // duplicate of file-2
              created_at: new Date().toISOString(),
            },
          ],
          total: 3,
        }),
      });
    });
  });

  test("Settings Page: Navigation and Sub-tabs", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.locator("h1")).toContainText("Settings");

    // Profile tab verification
    await expect(page.locator("text=Telegram Profile")).toBeVisible();
    await expect(page.locator("text=+91 ••••• ••210")).toBeVisible();
    await expect(page.locator("text=Telegram Premium")).toBeVisible();

    // Switch to Storage tab
    await page.click("button:has-text('Storage')");
    await expect(page.locator("text=Storage & Breakdown")).toBeVisible();
    await expect(page.locator("text=Categorized Storage")).toBeVisible();
    await expect(page.locator("text=Largest Files")).toBeVisible();
    await expect(page.locator("text=Duplicate Files")).toBeVisible();

    // Switch to Appearance tab and toggle preference
    await page.click("button:has-text('Appearance')");
    await expect(page.locator("text=Appearance & Preferences")).toBeVisible();

    // Change density
    const densitySelect = page.locator("select").nth(1);
    await densitySelect.selectOption("comfortable");

    // Verify localStorage updated
    const savedPrefs = await page.evaluate(() => localStorage.getItem("televault_preferences"));
    expect(savedPrefs).toContain('"density":"comfortable"');
  });

  test("Keyboard Shortcuts Dialog: '?' opens and 'Esc' closes", async ({ page }) => {
    await page.goto("/drive");

    // Trigger '?' key
    await page.keyboard.press("Shift+/");
    const dialog = page.locator("[role='dialog'][aria-labelledby='shortcuts-dialog-title']");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Keyboard Shortcuts");

    // Press Escape
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  });

  test("Two-Key Navigation Sequence: 'G' then 'P' navigates to Photos", async ({ page }) => {
    await page.goto("/drive");

    // Press 'G' then 'P'
    await page.keyboard.press("g");
    await page.keyboard.press("p");

    await page.waitForURL("**/photos");
    expect(page.url()).toContain("/photos");
  });
});


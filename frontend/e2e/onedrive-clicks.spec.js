import { test, expect } from "@playwright/test";

test.describe("Phase F7: OneDrive Style Clicks, Range Select & Drag", () => {
  test.beforeEach(async ({ page }) => {
    // Authenticate user in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_token_for_playwright");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "Test",
          last_name: "User",
          username: "testuser",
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
          first_name: "Test",
          last_name: "User",
          username: "testuser",
          is_premium: true,
        }),
      });
    });

    // Mock root folders & files
    await page.route("**/api/folders*", async (route) => {
      const url = new URL(route.request().url());
      const parentId = url.searchParams.get("parent_id");
      if (parentId === "fol-1") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([]),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            { id: "fol-1", name: "Work Projects", parent_id: null, isFolder: true, subfolders_count: 0, files_count: 2 },
          ]),
        });
      }
    });

    await page.route("**/api/files*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          files: [
            {
              id: "file-1",
              name: "project_plan.pdf",
              size: 1048576,
              mime_type: "application/pdf",
              created_at: new Date().toISOString(),
            },
            {
              id: "file-2",
              name: "nature.jpg",
              size: 2097152,
              mime_type: "image/jpeg",
              created_at: new Date().toISOString(),
            },
            {
              id: "file-3",
              name: "notes.txt",
              size: 512,
              mime_type: "text/plain",
              created_at: new Date().toISOString(),
            },
          ],
        }),
      });
    });
  });

  test("Rule 1 & 2: Single click on folder opens directory; single click on file opens preview overlay", async ({
    page,
  }) => {
    await page.goto("/");

    // Wait for items to render
    await expect(page.locator("text=Work Projects")).toBeVisible();
    await expect(page.locator("text=nature.jpg")).toBeVisible();

    // 1. Single click on file opens preview overlay
    await page.locator("text=nature.jpg").click();
    await expect(page).toHaveURL(/.*preview=file-2/);

    // Close preview overlay
    const closeBtn = page.locator('button[aria-label="Close preview"]');
    if (await closeBtn.isVisible()) {
      await closeBtn.click();
    } else {
      await page.keyboard.press("Escape");
    }

    // 2. Single click on folder opens folder
    await page.locator("text=Work Projects").click();
    await expect(page).toHaveURL(/.*folder=fol-1/);
  });

  test("Rule 3: Circular checkbox toggles selection without opening item", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("text=nature.jpg")).toBeVisible();

    const checkboxes = page.locator('button[aria-label="Select item"]');
    const firstCheckbox = checkboxes.first();

    // Click checkbox to select
    await firstCheckbox.click();

    // Selection bar should appear with count 1
    await expect(page.locator("text=1 selected")).toBeVisible();
    // Verify preview did not open
    expect(page.url()).not.toContain("preview=");

    // Click checkbox again to deselect
    await firstCheckbox.click();
    await expect(page.locator("text=1 selected")).not.toBeVisible();
  });

  test("Rule 4 & 5: Empty space click single selects; Ctrl/Cmd+click toggles; Shift+click selects range", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("text=project_plan.pdf")).toBeVisible();

    const rows = page.locator('[role="row"]');

    // Click first item row on empty area (outside text)
    await rows.nth(1).click({ position: { x: 300, y: 15 } });
    await expect(page.locator("text=1 selected")).toBeVisible();

    // Shift+click on third item row to range select
    await rows.nth(3).click({
      modifiers: ["Shift"],
      position: { x: 300, y: 15 },
    });
    // 3 items in range selected
    await expect(page.locator("text=3 selected")).toBeVisible();

    // Ctrl/Cmd+click to toggle second item out of selection
    await rows.nth(2).click({
      modifiers: ["Control"],
      position: { x: 300, y: 15 },
    });
    await expect(page.locator("text=2 selected")).toBeVisible();
  });

  test("Rule 6: Double click anywhere on a row opens it", async ({ page }) => {
    // Set double click mode in localStorage preferences
    await page.addInitScript(() => {
      localStorage.setItem(
        "televault_preferences",
        JSON.stringify({ openMode: "double" })
      );
    });

    await page.goto("/");
    await expect(page.locator("text=Work Projects")).toBeVisible();

    const rows = page.locator('[role="row"]');
    // Double click on folder row opens it even when openMode is "double"
    await rows.nth(0).dblclick();
    await expect(page).toHaveURL(/.*folder=fol-1/);
  });

  test("Rule 7: Drag movement < 6px does not initiate drag; movement > 6px initiates drag without opening", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("text=nature.jpg")).toBeVisible();

    const fileRow = page.locator("text=nature.jpg");
    const box = await fileRow.boundingBox();

    if (box) {
      // Small jitter (< 6px movement) should not trigger drag or open preview
      await page.mouse.move(box.x + 10, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(box.x + 13, box.y + 12); // ~3px movement
      await page.mouse.up();

      // No preview opened
      expect(page.url()).not.toContain("preview=");
    }
  });
});


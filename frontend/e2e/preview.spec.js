import { test, expect } from "@playwright/test";

test.describe("PreviewOverlay E2E", () => {
  test.beforeEach(async ({ page }) => {
    // Mock user authentication session
    await page.addInitScript(() => {
      localStorage.setItem("televault_token", "mock_jwt_token_for_e2e");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "TestUser",
          storage_channel_id: 123456,
        })
      );
    });

    // Mock API /api/folders/root
    await page.route("**/api/folders/root", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          folder: null,
          breadcrumbs: [{ id: null, name: "Home" }],
          subfolders: [],
          files: [
            {
              id: "file-img-1",
              name: "mountain_landscape.jpg",
              size: 2048500,
              mime_type: "image/jpeg",
              sha256: "hash123",
              created_at: new Date().toISOString(),
            },
            {
              id: "file-vid-2",
              name: "timelapse_sunset.mp4",
              size: 15480000,
              mime_type: "video/mp4",
              sha256: "hash456",
              created_at: new Date().toISOString(),
            },
            {
              id: "file-doc-3",
              name: "project_notes.txt",
              size: 4096,
              mime_type: "text/plain",
              sha256: "hash789",
              created_at: new Date().toISOString(),
            },
          ],
        }),
      });
    });

    // Mock single file metadata
    await page.route("**/api/files/*", async (route) => {
      const url = route.request().url();
      const fileId = url.split("/api/files/")[1]?.split("?")[0]?.split("/")[0];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: fileId,
          name: fileId === "file-vid-2" ? "timelapse_sunset.mp4" : "mountain_landscape.jpg",
          size: 2048500,
          mime_type: fileId === "file-vid-2" ? "video/mp4" : "image/jpeg",
          sha256: "hash123",
          created_at: new Date().toISOString(),
        }),
      });
    });
  });

  test("opens preview on double click or query param, navigates with arrow keys, and closes with Esc", async ({ page }) => {
    // Navigate to Drive
    await page.goto("http://localhost:3000/drive");

    // Wait for file list to render
    await expect(page.locator("text=mountain_landscape.jpg")).toBeVisible();

    // Double click file to open preview
    await page.locator("text=mountain_landscape.jpg").dblclick();

    // Verify preview overlay is opened
    const overlay = page.locator('div[role="dialog"][aria-modal="true"]');
    await expect(overlay).toBeVisible();

    // Check URL has ?preview=file-img-1
    expect(page.url()).toContain("preview=file-img-1");

    // Check top bar filename
    await expect(overlay.locator("h2")).toContainText("mountain_landscape.jpg");

    // Check bottom counter
    await expect(overlay.locator("footer")).toContainText("1 of 3");

    // Navigate to next item using ArrowRight key
    await page.keyboard.press("ArrowRight");

    // Expect URL and header to update to file-vid-2
    await expect(overlay.locator("h2")).toContainText("timelapse_sunset.mp4");
    expect(page.url()).toContain("preview=file-vid-2");
    await expect(overlay.locator("footer")).toContainText("2 of 3");

    // Navigate back to first item using ArrowLeft key
    await page.keyboard.press("ArrowLeft");
    await expect(overlay.locator("h2")).toContainText("mountain_landscape.jpg");
    expect(page.url()).toContain("preview=file-img-1");

    // Close preview using Escape key
    await page.keyboard.press("Escape");

    // Verify preview overlay closed
    await expect(overlay).not.toBeVisible();
    expect(page.url()).not.toContain("preview=");
  });
});


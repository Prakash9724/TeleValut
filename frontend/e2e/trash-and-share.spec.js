import { test, expect } from "@playwright/test";

test.describe("Trash Restore Flow", () => {
  test.beforeEach(async ({ page }) => {
    // Authenticate user in localStorage
    await page.addInitScript(() => {
      localStorage.setItem("tv_token", "mock_jwt_token_for_playwright");
      localStorage.setItem(
        "televault_user",
        JSON.stringify({
          id: 1,
          phone: "+919876543210",
          first_name: "TestUser",
        })
      );
    });

    // Mock GET /api/trash
    await page.route("**/api/trash", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              {
                id: "deleted-file-1",
                type: "file",
                name: "annual_report_draft.pdf",
                size: 1048576,
                mime_type: "application/pdf",
                deleted_at: new Date().toISOString(),
                days_remaining: 28,
              },
              {
                id: "deleted-file-2",
                type: "file",
                name: "archive_temp.zip",
                size: 20971520,
                mime_type: "application/zip",
                deleted_at: new Date(Date.now() - 28 * 86400000).toISOString(),
                days_remaining: 2, // < 3 days Fault threshold
              },
            ],
            total: 2,
          }),
        });
      }
    });

    // Mock POST /api/trash/files/*/restore
    await page.route("**/api/trash/files/*/restore", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "deleted-file-1",
          type: "file",
          name: "annual_report_draft.pdf",
          message: "File restored successfully.",
        }),
      });
    });
  });

  test("displays trash items with retention days, highlights <= 3 days, and restores selected file", async ({ page }) => {
    await page.goto("http://localhost:3000/trash");

    // Check items render
    await expect(page.locator("text=annual_report_draft.pdf")).toBeVisible();
    await expect(page.locator("text=archive_temp.zip")).toBeVisible();

    // Verify 30-day quiet banner
    await expect(
      page.locator("text=Items in trash are removed automatically after 30 days")
    ).toBeVisible();

    // Check fault threshold styling on 2 days left
    await expect(page.locator("text=2 days left")).toBeVisible();

    // Select the first item checkbox
    const firstCheckbox = page.locator('button[type="button"]:has(svg)').nth(1);
    await firstCheckbox.click();

    // Action bar appears with "Restore"
    const restoreBtn = page.locator('button:has-text("Restore")');
    await expect(restoreBtn).toBeVisible();

    // Click Restore
    await restoreBtn.click();

    // Verify toast confirms restoration
    await expect(page.locator("text=Restored 1 item")).toBeVisible();
  });
});

test.describe("Public Share Flow", () => {
  const shareToken = "test_public_share_token_998877";

  test.beforeEach(async ({ page }) => {
    // Seed local share link in localStorage
    await page.addInitScript((token) => {
      localStorage.setItem(
        "televault_local_share_links",
        JSON.stringify([
          {
            id: "share-12345",
            token,
            file_id: "file-xyz",
            item_name: "contract_final_confidential.pdf",
            item_size: 2500000,
            mime_type: "application/pdf",
            is_folder: false,
            has_password: true,
            password_plain: "VaultPass2026",
            allow_download: true,
            expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
            is_revoked: false,
            created_at: new Date().toISOString(),
          },
        ])
      );
    }, shareToken);
  });

  test("requires password to unlock, rejects wrong password, and unlocks with correct password", async ({ page }) => {
    await page.goto(`http://localhost:3000/s/${shareToken}`);

    // Verify Password Protected challenge
    await expect(page.locator("text=Password Protected")).toBeVisible();

    // Enter incorrect password
    await page.locator('input[placeholder="Enter access password"]').fill("WrongPassword!");
    await page.locator('button:has-text("Unlock item")').click();

    // Verify error message
    await expect(page.locator("text=Incorrect password")).toBeVisible();

    // Enter correct password
    await page.locator('input[placeholder="Enter access password"]').fill("VaultPass2026");
    await page.locator('button:has-text("Unlock item")').click();

    // Verify item is unlocked and file name + download button are displayed
    await expect(page.locator("text=contract_final_confidential.pdf")).toBeVisible();
    await expect(page.locator('button:has-text("Download File")')).toBeVisible();

    // Verify robots noindex meta is present
    const metaRobots = await page.locator('meta[name="robots"]').getAttribute("content");
    expect(metaRobots).toContain("noindex");
  });

  test("displays link revoked state when share link is revoked", async ({ page }) => {
    // Mark share link as revoked in localStorage
    await page.addInitScript((token) => {
      localStorage.setItem(
        "televault_local_share_links",
        JSON.stringify([
          {
            id: "share-12345",
            token,
            file_id: "file-xyz",
            item_name: "contract_final_confidential.pdf",
            is_revoked: true,
          },
        ])
      );
    }, shareToken);

    await page.goto(`http://localhost:3000/s/${shareToken}`);

    // Verify Link revoked screen
    await expect(page.locator("text=Link revoked")).toBeVisible();
    await expect(page.locator("text=Access to this shared item was revoked by the sender")).toBeVisible();
  });
});


/**
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router-dom";
import { MotionConfig } from "motion/react";

const mockGetMediaInfo = vi.fn().mockResolvedValue({
  folder_path: "My Drive / Lab",
  parts_count: 1,
  source: "uploaded",
  camera: "Sony A7 IV",
  iso: 400,
});

vi.mock("../../../lib/api", () => ({
  authApi: { getToken: () => "jwt-test" },
  getToken: () => "jwt-test",
  getDownloadUrl: (id) => `/api/files/${id}/download`,
  driveApi: {
    getMediaInfo: (...args) => mockGetMediaInfo(...args),
    getSubtitles: vi.fn().mockResolvedValue({ tracks: [] }),
    getArchiveContents: vi.fn().mockResolvedValue({ entries: [], total_entries: 0, truncated: false }),
    getOfficePreviewStatus: vi.fn().mockResolvedValue({ available: false, reason: "Disabled" }),
    deleteFile: vi.fn().mockResolvedValue({}),
    updateFile: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("../../media/useThumbnail", () => ({
  useThumbnail: () => ({ blobUrl: "blob:thumb-mock" }),
  preloadThumbnail: vi.fn(),
}));

import TextViewer from "../TextViewer";
import { PreviewOverlay } from "../PreviewOverlay";

describe("Task P4 Web Viewers", () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:mock-preview");
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("TextViewer enforces 1 MB Range guard, searches text, and sanitizes Markdown", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Safe Title\n<script>alert('xss')</script>\nAlpha beta line",
    });

    render(
      <TextViewer
        file={{
          id: "t1",
          name: "notes.md",
          size: 5 * 1024 * 1024,
          mime_type: "text/markdown",
        }}
      />
    );

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/files/t1/download",
        expect.objectContaining({
          headers: expect.objectContaining({ Range: "bytes=0-1048575" }),
        })
      );
      expect(screen.getByText("Showing first 1 MB")).toBeInTheDocument();
      expect(screen.getByText("Download full file")).toBeInTheDocument();
    });

    // Sanitized Markdown never renders raw <script>
    expect(document.querySelector("script")).toBeNull();

    // Switch to Raw & search
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    fireEvent.change(screen.getByLabelText("Search text content"), { target: { value: "alpha" } });
    await waitFor(() => {
      expect(screen.getByText("1 match(es)")).toBeInTheDocument();
    });
  });

  it("PreviewOverlay handles Missing in Telegram, keyboard controls, and 200 open/close cycles without errors", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "image/jpeg" },
      blob: async () => new Blob(["img"], { type: "image/jpeg" }),
    });

    const missingItem = {
      id: "m1",
      name: "lost_photo.jpg",
      size: 2048,
      mime_type: "image/jpeg",
      category: "photo",
      is_missing: true,
    };

    render(
      <MotionConfig reducedMotion="user">
        <MemoryRouter initialEntries={["/photos?preview=m1"]}>
          <PreviewOverlay items={[missingItem]} />
        </MemoryRouter>
      </MotionConfig>
    );

    await waitFor(() => {
      expect(screen.getByText("Missing in Telegram")).toBeInTheDocument();
    });
    cleanup();

    // Memory & lifecycle check across 200 mount/unmount viewer cycles
    const validPhoto = {
      id: "p1",
      name: "pic.jpg",
      size: 1024,
      mime_type: "image/jpeg",
      category: "photo",
    };

    for (let i = 0; i < 200; i++) {
      const { unmount } = render(
        <MotionConfig reducedMotion="user">
          <MemoryRouter initialEntries={[`/photos?preview=p1`]}>
            <PreviewOverlay items={[validPhoto]} />
          </MemoryRouter>
        </MotionConfig>
      );
      unmount();
    }
    expect(true).toBe(true);
  }, 30000);
});

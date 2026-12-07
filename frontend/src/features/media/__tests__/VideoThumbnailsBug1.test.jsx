/**
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("../../../lib/api", () => ({
  authApi: { getToken: () => "jwt-test" },
  getToken: () => "jwt-test",
  getThumbnailUrl: (id, size = "sm") => `/api/files/${id}/thumbnail?size=${size}`,
  getDownloadUrl: (id) => `/api/files/${id}/download`,
}));

import { imageLoaderQueue } from "../../../lib/image-loader";
import { OptimizedImage } from "../../../components/optimized-image";

describe("Bug 1 Web Video Thumbnails (202/204 handling, no retry loops or /download fallback)", () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:mock-thumb");
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("imageLoaderQueue stops cleanly on HTTP 204 / X-Thumb-Status: failed", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      headers: { get: (h) => (h.toLowerCase() === "x-thumb-status" ? "failed" : "") },
      blob: async () => new Blob(),
    });

    await expect(
      imageLoaderQueue.enqueue("vid-fail-q", "/api/files/vid-fail-q/thumbnail?size=md", 10)
    ).rejects.toMatchObject({
      thumbFailed: true,
      status: 204,
    });
  });

  it("OptimizedImage displays calm video card with duration + Retry on failed video without /download requests", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url) => {
      if (String(url).includes("/api/thumbnails/prioritize")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({ queued: 1 }),
        };
      }
      return {
        ok: true,
        status: 204,
        headers: { get: (h) => (h.toLowerCase() === "x-thumb-status" ? "failed" : "") },
        blob: async () => new Blob(),
      };
    });

    render(
      <OptimizedImage
        file={{
          id: "vid-fail-1",
          name: "clip.mp4",
          mime_type: "video/mp4",
          category: "video",
          duration_seconds: 95,
          thumbnail_status: "failed",
        }}
        size="md"
        isPriority={true}
        className="w-40 h-40"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("1:35")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    });

    // Verify no /download fallback was ever attempted for a video
    const requestedUrls = globalThis.fetch.mock.calls.map((c) => String(c[0]));
    expect(requestedUrls.some((u) => u.includes("/download"))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => {
      const prioritizeCalls = globalThis.fetch.mock.calls.filter((c) =>
        String(c[0]).includes("/api/thumbnails/prioritize")
      );
      expect(prioritizeCalls.length).toBe(1);
    });
  });
});

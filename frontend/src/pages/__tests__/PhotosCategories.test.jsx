/**
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";

const mockGetPhotos = vi.fn();
const mockGetCategoryCounts = vi.fn();

vi.mock("../../lib/api", () => ({
  driveApi: {
    getPhotos: (...args) => mockGetPhotos(...args),
    getCategoryCounts: (...args) => mockGetCategoryCounts(...args),
    getFiles: vi.fn().mockResolvedValue({ files: [] }),
    deleteFile: vi.fn().mockResolvedValue({}),
  },
  favoritesApi: {
    toggleFile: vi.fn().mockResolvedValue({ is_favorite: true }),
  },
  getDownloadUrl: (id) => `/api/files/${id}/download`,
  getToken: () => "test-token",
  authApi: {
    getToken: () => "test-token",
    getMe: vi.fn().mockResolvedValue({ first_name: "Test", phone_number: "+10000000000" }),
  },
}));

vi.mock("../../lib/event-source", () => ({
  eventSourceStore: {
    subscribe: () => () => {},
  },
}));

vi.mock("../../components/app-shell", () => ({
  AppShell: ({ children }) => <div data-testid="app-shell">{children}</div>,
}));

vi.mock("../../features/media/OptimizedImage", () => ({
  OptimizedImage: ({ file }) => <img alt={file.name} data-testid={`tile-img-${file.id}`} />,
}));

import Photos from "../Photos";

const SAMPLE_PHOTOS = [
  {
    id: "p1",
    name: "sunset.jpg",
    mime_type: "image/jpeg",
    category: "photo",
    subtype: "photo",
    created_at: "2026-12-01T10:00:00Z",
    width: 1200,
    height: 900,
    is_favorite: true,
  },
  {
    id: "p2",
    name: "reaction.gif",
    mime_type: "image/gif",
    category: "photo",
    subtype: "gif",
    created_at: "2026-12-01T11:00:00Z",
    width: 800,
    height: 800,
    is_favorite: false,
  },
  {
    id: "p3",
    name: "sensor.dng",
    mime_type: "application/octet-stream",
    category: "photo",
    subtype: "raw",
    created_at: "2026-12-01T12:00:00Z",
    width: 4000,
    height: 3000,
    is_favorite: false,
  },
];

const SAMPLE_VIDEOS = [
  {
    id: "v1",
    name: "clip.mp4",
    mime_type: "application/octet-stream",
    category: "video",
    subtype: "video",
    duration_seconds: 45,
    created_at: "2026-12-01T13:00:00Z",
    width: 1920,
    height: 1080,
    is_favorite: false,
  },
];

describe("Photos category filters and server counts", () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        disconnect() {}
        unobserve() {}
      };
    }

    mockGetCategoryCounts.mockResolvedValue({
      counts: { photo: 3, video: 1 },
      media_total: 4,
      total: 4,
    });

    mockGetPhotos.mockImplementation(async ({ category, favorites }) => {
      if (favorites) {
        return { files: [SAMPLE_PHOTOS[0]], total: 1, has_more: false };
      }
      if (category === "photo") {
        return { files: SAMPLE_PHOTOS, total: 3, has_more: false };
      }
      if (category === "video") {
        return { files: SAMPLE_VIDEOS, total: 1, has_more: false };
      }
      return { files: [...SAMPLE_PHOTOS, ...SAMPLE_VIDEOS], total: 4, has_more: false };
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("displays server counts, sends canonical category queries with AbortSignal, and isolates tabs", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MotionConfig reducedMotion="user">
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <Photos />
          </MemoryRouter>
        </QueryClientProvider>
      </MotionConfig>
    );

    // Wait for initial All query + server counts
    await waitFor(() => {
      expect(mockGetPhotos).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "all",
          favorites: false,
        })
      );
    });
    expect(mockGetPhotos.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Photos/i })).toHaveTextContent("3");
      expect(screen.getByRole("button", { name: /Videos/i })).toHaveTextContent("1");
    });

    // Switch to Photos -> only photos requested
    fireEvent.click(screen.getByRole("button", { name: /Photos/i }));
    await waitFor(() => {
      expect(mockGetPhotos).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "photo",
          favorites: false,
        })
      );
    });

    // Switch to Videos -> only videos requested
    fireEvent.click(screen.getByRole("button", { name: /Videos/i }));
    await waitFor(() => {
      expect(mockGetPhotos).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "video",
          favorites: false,
        })
      );
    });

    // Switch to Favorites -> favorites: true requested server-side
    fireEvent.click(screen.getByRole("button", { name: /Favorites/i }));
    await waitFor(() => {
      expect(mockGetPhotos).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "all",
          favorites: true,
        })
      );
    });
  });

  it("shows category-specific empty state when Videos returns empty", async () => {
    mockGetPhotos.mockImplementation(async ({ category }) => {
      if (category === "video") return { files: [], total: 0, has_more: false };
      return { files: SAMPLE_PHOTOS, total: 3, has_more: false };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MotionConfig reducedMotion="user">
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <Photos />
          </MemoryRouter>
        </QueryClientProvider>
      </MotionConfig>
    );

    await waitFor(() => expect(mockGetPhotos).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /Videos/i }));

    await waitFor(() => {
      expect(screen.getByText("No videos yet")).toBeInTheDocument();
    });
  });
});

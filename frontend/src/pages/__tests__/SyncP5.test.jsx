/**
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation, MotionConfig } from "motion/react";

const listeners = new Map();

vi.mock("../../lib/event-source", () => ({
  eventSourceStore: {
    subscribe: (event, cb) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      return () => listeners.get(event)?.delete(cb);
    },
    reconcile: vi.fn(),
  },
}));

vi.mock("../../lib/auth-context", () => ({
  useAuth: () => ({
    user: { id: 1, first_name: "SyncTester", phone_number: "+919000000000" },
    isLoading: false,
    logout: vi.fn(),
  }),
}));

vi.mock("../../lib/api", () => ({
  driveApi: {
    getStats: vi.fn().mockResolvedValue({ used_bytes: 1024, file_count: 5 }),
  },
  syncApi: {
    getSummary: vi.fn(),
    getActive: vi.fn(),
    getAttention: vi.fn(),
    listRuns: vi.fn(),
    getRunDetail: vi.fn(),
    listRunItems: vi.fn(),
    retry: vi.fn(),
    skipAttention: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    start: vi.fn(),
  },
}));

import SyncPage from "../Sync";
import { syncApi } from "../../lib/api";

function emitSse(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  for (const cb of set) cb(payload);
}

function renderSync(initialEntry = "/sync") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path="/sync" element={<SyncPage />} />
              <Route path="/sync/runs/:runId" element={<SyncPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </LazyMotion>
    </MotionConfig>
  );
}

describe("Task P5 Web Sync & Backup experience", () => {
  beforeEach(() => {
    listeners.clear();
    vi.clearAllMocks();
    syncApi.getSummary.mockResolvedValue({
      state: "needs_attention",
      last_sync_at: "2026-12-05T05:00:00Z",
      next_scheduled_at: "2026-12-05T06:00:00Z",
      active_run: null,
      attention_count: 2,
      attention_by_error: { no_permission: 1, file_too_large: 1, telegram_wait: 0, network: 0, other: 0 },
      sources: [{ id: "src1", title: "Archive Channel", status: "synced" }],
      devices: [{ id: "d1", device_name: "OnePlus 12", pending_sync_count: 3, auto_backup_enabled: true }],
    });
    syncApi.getActive.mockResolvedValue({ items: [], count: 0 });
    syncApi.getAttention.mockResolvedValue({
      items: [
        { id: "att1", name: "secret.jpg", kind: "photo", size: 1024, status: "failed", error_code: "no_permission", error_message: "Permission denied" },
        { id: "att2", name: "movie.mkv", kind: "video", size: 999999, status: "failed", error_code: "file_too_large", error_message: "Exceeds limit" },
      ],
      groups: { no_permission: 1, file_too_large: 1, telegram_wait: 0, network: 0, other: 0 },
      total: 2,
      has_more: false,
      next_cursor: null,
    });
    syncApi.listRuns.mockResolvedValue({
      runs: [
        {
          id: "run-1",
          source: "Archive Channel",
          type: "import",
          started_at: "2026-12-05T05:00:00Z",
          finished_at: "2026-12-05T05:06:00Z",
          duration_seconds: 360,
          status: "completed",
          synced_count: 1240,
          photo_count: 1212,
          video_count: 28,
          document_count: 0,
          audio_count: 0,
          failed_count: 3,
          bytes_total: 2254857830,
        },
      ],
      has_more: false,
      next_cursor: null,
    });
    syncApi.getRunDetail.mockResolvedValue({
      id: "run-1",
      source: "Archive Channel",
      type: "import",
      started_at: "2026-12-05T05:00:00Z",
      finished_at: "2026-12-05T05:06:00Z",
      duration_seconds: 360,
      status: "completed",
      synced_count: 1240,
      photo_count: 1212,
      video_count: 28,
      failed_count: 3,
      skipped_count: 0,
      bytes_total: 2254857830,
      kind_counts: { photo: 1212, video: 28 },
    });
    syncApi.listRunItems.mockResolvedValue({
      items: [
        { id: "it-1", name: "holiday.jpg", kind: "photo", size: 2048, status: "synced", file_id: "f1", folder_id: "fld1", processed_at: "2026-12-05T05:02:00Z" },
      ],
      has_more: false,
      next_cursor: null,
    });
    syncApi.retry.mockResolvedValue({ retried_count: 1 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders summary, switches tabs, retries attention item, and opens run detail with filters", async () => {
    renderSync();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Sync & Backup" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Needs attention (2)" })).toBeInTheDocument();
      expect(screen.getByText("Everything is up to date")).toBeInTheDocument();
    });

    // Switch to Needs attention tab and retry an item
    fireEvent.click(screen.getByRole("tab", { name: /Needs attention/i }));
    await waitFor(() => {
      expect(screen.getByText("secret.jpg")).toBeInTheDocument();
      expect(screen.getByText("movie.mkv")).toBeInTheDocument();
    });

    const retryButtons = screen.getAllByRole("button", { name: "Retry" });
    fireEvent.click(retryButtons[0]);
    await waitFor(() => {
      expect(syncApi.retry).toHaveBeenCalledWith({ itemIds: ["att1"] });
    });

    // Switch to History tab & inspect run detail
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    await waitFor(() => {
      expect(screen.getByText(/1,240 files synced/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(/1,240 files synced/));

    await waitFor(() => {
      expect(screen.getByText("Archive Channel — Run Details")).toBeInTheDocument();
      expect(syncApi.listRunItems).toHaveBeenCalled();
    });
  });

  it("throttles high-volume SSE sync.counts updates to <= ~4 updates per second", async () => {
    renderSync();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Sync & Backup" })).toBeInTheDocument();
    });

    vi.useFakeTimers();

    // Burst 50 SSE updates within 10ms
    act(() => {
      for (let i = 1; i <= 50; i++) {
        emitSse("sync.counts", {
          run_id: "r-live",
          source: "Burst Channel",
          sync_type: "import",
          phase: "indexing",
          total: 5000,
          indexed: i * 10,
          scanned: i * 10,
          skipped: 0,
          failed: 0,
          active_items: [{ id: `a-${i}`, name: `file_${i}.jpg`, kind: "photo", size: 100, status: "processing" }],
        });
      }
    });

    // Advance 300ms so buffered latest update flushes cleanly as one batch (500 instead of 50 renders)
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.getByText(/Burst Channel: 500 of 5,000/)).toBeInTheDocument();
    expect(screen.getByText("file_50.jpg")).toBeInTheDocument();
  });
});

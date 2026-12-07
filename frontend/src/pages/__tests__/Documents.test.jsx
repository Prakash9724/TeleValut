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

const mockGetDocuments = vi.fn();
const mockGetDocumentCounts = vi.fn();
const mockDeleteFile = vi.fn().mockResolvedValue({});
const mockRestoreFile = vi.fn().mockResolvedValue({});

vi.mock("../../lib/api", () => ({
  driveApi: {
    getDocuments: (...args) => mockGetDocuments(...args),
    getDocumentCounts: (...args) => mockGetDocumentCounts(...args),
    getFolders: vi.fn().mockResolvedValue([]),
    deleteFile: (...args) => mockDeleteFile(...args),
    restoreFile: (...args) => mockRestoreFile(...args),
    updateFile: vi.fn().mockResolvedValue({}),
  },
  favoritesApi: {
    toggleFile: vi.fn().mockResolvedValue({ is_favorite: true }),
  },
  shareApi: {
    create: vi.fn().mockResolvedValue({ token: "doc-share-123" }),
    list: vi.fn().mockResolvedValue({ links: [] }),
  },
  getDownloadUrl: (id) => `/api/files/${id}/download`,
  getToken: () => "test-token",
  authApi: {
    getToken: () => "test-token",
    getMe: vi.fn().mockResolvedValue({ first_name: "Test", phone_number: "+10000000000" }),
  },
}));

vi.mock("../../lib/event-source", () => ({
  eventSourceStore: { subscribe: () => () => {} },
}));

vi.mock("../../lib/upload-manager", () => ({
  uploadManager: {
    subscribe: () => () => {},
    enqueueFiles: vi.fn(),
  },
}));

vi.mock("../../components/app-shell", () => ({
  AppShell: ({ children }) => <div data-testid="app-shell">{children}</div>,
}));

vi.mock("../../components/optimized-image", () => ({
  OptimizedImage: ({ file }) => <img alt={file.name} data-testid={`pdf-thumb-${file.id}`} />,
}));

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count, estimateSize }) => ({
    getTotalSize: () => count * 58,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * (typeof estimateSize === "function" ? estimateSize(index) : 58),
        size: typeof estimateSize === "function" ? estimateSize(index) : 58,
      })),
  }),
}));

import Documents from "../Documents";
import { selectionStore } from "../../lib/selection-store";

const SAMPLE_DOCS = [
  {
    id: "d1",
    name: "Q4_Financial_Report.pdf",
    size: 204800,
    mime_type: "application/pdf",
    category: "document",
    subtype: "pdf",
    has_thumbnail: true,
    folder_path: "My Drive / Finance",
    is_favorite: false,
    is_shared: true,
    parts_count: 1,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
  },
  {
    id: "d2",
    name: "Notes_Archive.zip",
    size: 512000,
    mime_type: "application/zip",
    category: "archive",
    subtype: "archive",
    has_thumbnail: false,
    folder_path: "My Drive",
    is_favorite: false,
    is_shared: false,
    parts_count: 1,
    created_at: "2026-12-01T12:00:00Z",
    updated_at: "2026-12-01T12:00:00Z",
  },
];

describe("Documents page", () => {
  beforeEach(() => {
    selectionStore.clear();
    mockGetDocumentCounts.mockResolvedValue({
      counts: { all: 2, pdf: 1, word: 0, excel: 0, powerpoint: 0, text_code: 0, ebook: 0, archive: 1, audio: 0, other: 0 },
      total: 2,
    });
    mockGetDocuments.mockImplementation(async ({ subtype }) => {
      const files =
        subtype === "pdf"
          ? [SAMPLE_DOCS[0]]
          : subtype === "archive"
            ? [SAMPLE_DOCS[1]]
            : SAMPLE_DOCS;
      return {
        files,
        total: files.length,
        has_more: false,
        next_cursor: null,
        subtype_counts: {
          all: 2, pdf: 1, word: 0, excel: 0, powerpoint: 0, text_code: 0, ebook: 0, archive: 1, audio: 0, other: 0,
        },
      };
    });
  });

  afterEach(() => {
    selectionStore.clear();
    cleanup();
    vi.clearAllMocks();
  });

  it("renders subtype chips with counts, switches PDF filter, supports sort, and handles selection + delete", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MotionConfig reducedMotion="user">
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <Documents />
          </MemoryRouter>
        </QueryClientProvider>
      </MotionConfig>
    );

    await waitFor(() => {
      expect(screen.getByText("Q4_Financial_Report.pdf")).toBeInTheDocument();
      expect(screen.getByText("Notes_Archive.zip")).toBeInTheDocument();
    });

    // Click PDF filter tab
    const pdfTab = screen.getByRole("tab", { name: /PDF/i });
    expect(pdfTab).toHaveTextContent("1");
    fireEvent.click(pdfTab);

    await waitFor(() => {
      expect(mockGetDocuments).toHaveBeenCalledWith(expect.objectContaining({ subtype: "pdf" }));
      expect(screen.queryByText("Notes_Archive.zip")).not.toBeInTheDocument();
    });

    // Change sort field to Size
    fireEvent.change(screen.getByLabelText("Sort documents by"), { target: { value: "size" } });
    await waitFor(() => {
      expect(mockGetDocuments).toHaveBeenCalledWith(expect.objectContaining({ sort: "size" }));
    });

    // Select item via checkbox and verify SelectionBar actions including Delete
    fireEvent.click(screen.getByLabelText("Select Q4_Financial_Report.pdf"));
    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: "Selection actions" })).toBeInTheDocument();
      expect(screen.getByTitle("Share selected")).toBeInTheDocument();
      expect(screen.getByTitle("Delete selected (Del)")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle("Delete selected (Del)"));
    await waitFor(() => {
      expect(mockDeleteFile).toHaveBeenCalledWith("d1");
    });
  });

  it("shows empty copy when no documents exist", async () => {
    mockGetDocuments.mockResolvedValue({
      files: [],
      total: 0,
      has_more: false,
      subtype_counts: { all: 0 },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MotionConfig reducedMotion="user">
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <Documents />
          </MemoryRouter>
        </QueryClientProvider>
      </MotionConfig>
    );

    await waitFor(() => {
      expect(
        screen.getByText("No documents yet. PDFs, Office files and other files you upload will appear here.")
      ).toBeInTheDocument();
    });
  });
});

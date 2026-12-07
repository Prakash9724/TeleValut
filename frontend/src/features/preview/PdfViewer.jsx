import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Search,
  List,
  Moon,
  Sun,
  Lock,
  FileText,
  Download,
  RefreshCw,
  Columns,
  Grid,
} from "lucide-react";
import { authApi } from "../../lib/api";

export default function PdfViewer({ file, convertedPreview = false }) {
  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(() => {
    try {
      const saved = parseInt(localStorage.getItem(`televault_pdf_page_${file.id}`) || "1", 10);
      return Number.isFinite(saved) && saved >= 1 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [pageInput, setPageInput] = useState(String(currentPage));
  const [scale, setScale] = useState(1.15);
  const [continuousMode, setContinuousMode] = useState(false);
  const [nightMode, setNightMode] = useState(false);
  const [showOutline, setShowOutline] = useState(false);
  const [showThumbs, setShowThumbs] = useState(false);
  const [outline, setOutline] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState([]);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordCallback, setPasswordCallback] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [selectedPageText, setSelectedPageText] = useState("");

  const canvasRefs = useRef(new Map());
  const token = authApi.getToken();
  const downloadUrl = `/api/files/${file.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;

  // Load PDF lazily via pdfjs-dist
  useEffect(() => {
    let cancelled = false;
    let loadedDoc = null;
    setIsLoading(true);
    setErrorMsg(null);
    setNeedsPassword(false);
    setPdfDoc(null);

    (async () => {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url
        ).toString();

        const res = await fetch(
          convertedPreview
            ? `/api/files/${file.id}/office-preview`
            : `/api/files/${file.id}/download`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buffer = await res.arrayBuffer();
        if (cancelled) return;

        const loadingTask = pdfjsLib.getDocument({ data: buffer });
        loadingTask.onPassword = (updatePassword) => {
          setNeedsPassword(true);
          setIsLoading(false);
          setPasswordCallback(() => updatePassword);
        };

        const doc = await loadingTask.promise;
        loadedDoc = doc;
        if (cancelled) {
          doc.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setNeedsPassword(false);
        setIsLoading(false);
        const clamped = Math.min(currentPage, doc.numPages);
        setCurrentPage(clamped);
        setPageInput(String(clamped));

        try {
          const ol = await doc.getOutline();
          if (!cancelled && Array.isArray(ol)) setOutline(ol);
        } catch {
          // ignore outline failure
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err?.message || "Unable to render PDF document");
          setIsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      loadedDoc?.destroy?.();
    };
  }, [file.id, convertedPreview, token]);

  // Persist last read page
  useEffect(() => {
    setPageInput(String(currentPage));
    try {
      localStorage.setItem(`televault_pdf_page_${file.id}`, String(currentPage));
    } catch {
      // ignore
    }
  }, [file.id, currentPage]);

  // Render active page(s) to canvas + extract searchable/selectable text
  const renderPageToCanvas = useCallback(
    async (pageNumber) => {
      if (!pdfDoc) return;
      const canvas = canvasRefs.current.get(pageNumber);
      if (!canvas) return;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const viewport = page.getViewport({ scale });
        const ctx = canvas.getContext("2d");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvasContext: ctx, viewport }).promise;

        if (pageNumber === currentPage) {
          const tc = await page.getTextContent();
          setSelectedPageText(tc.items.map((it) => it.str).join(" "));
        }
      } catch {
        // ignore cancelled render
      }
    },
    [pdfDoc, scale, currentPage]
  );

  useEffect(() => {
    if (!pdfDoc) return;
    if (continuousMode) {
      for (let p = 1; p <= Math.min(numPages, 30); p++) {
        renderPageToCanvas(p);
      }
    } else {
      renderPageToCanvas(currentPage);
    }
  }, [pdfDoc, numPages, currentPage, scale, continuousMode, renderPageToCanvas]);

  // Search inside PDF pages
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!pdfDoc || !q) {
      setSearchMatches([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const hits = [];
      for (let p = 1; p <= Math.min(pdfDoc.numPages, 150); p++) {
        if (cancelled) return;
        const page = await pdfDoc.getPage(p);
        const content = await page.getTextContent();
        const combined = content.items.map((i) => i.str).join(" ");
        if (combined.toLowerCase().includes(q)) {
          hits.push(p);
        }
      }
      if (!cancelled) {
        setSearchMatches(hits);
        if (hits.length > 0 && !hits.includes(currentPage)) {
          setCurrentPage(hits[0]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, searchQuery]);

  if (needsPassword) {
    return (
      <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm w-full text-ink shadow-lg space-y-3">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <Lock className="w-4 h-4 text-marigold" />
          <span>Password-protected PDF</span>
        </div>
        <p className="text-xs text-slate">Enter the document password to unlock this PDF.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setIsLoading(true);
            passwordCallback?.(passwordInput);
          }}
          className="space-y-2"
        >
          <input
            type="password"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="PDF password"
            className="w-full h-8 px-2.5 bg-fog border border-rule rounded-btn text-xs text-ink outline-none focus:border-ink"
          />
          <button
            type="submit"
            className="w-full h-8 bg-ink text-sheet rounded-btn text-xs font-medium hover:opacity-90"
          >
            Unlock PDF
          </button>
        </form>
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="bg-sheet rounded-panel p-6 max-w-sm text-center border border-rule shadow text-ink">
        <FileText className="w-10 h-10 text-slate mx-auto mb-2" />
        <h3 className="text-sm font-semibold mb-1">{file.name}</h3>
        <p className="text-xs text-slate mb-4">
          {errorMsg}. You can download the PDF to view it locally.
        </p>
        <a
          href={downloadUrl}
          download={file.name}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90"
        >
          <Download className="w-3.5 h-3.5" />
          Download PDF
        </a>
      </div>
    );
  }

  if (isLoading || !pdfDoc) {
    return (
      <div className="flex flex-col items-center gap-2 text-sheet/80">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <span className="text-xs">Rendering PDF...</span>
      </div>
    );
  }

  const pagesToShow = continuousMode
    ? Array.from({ length: Math.min(numPages, 30) }, (_, i) => i + 1)
    : [currentPage];

  return (
    <div className="w-full max-w-5xl h-[82vh] bg-sheet border border-rule rounded-panel flex flex-col overflow-hidden shadow-xl text-ink">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-rule bg-fog/60 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5">
          {convertedPreview && (
            <span className="px-2 py-0.5 rounded bg-marigold/15 text-marigold font-medium text-[11px]">
              Converted preview
            </span>
          )}
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            aria-label="Previous PDF page"
            className="p-1 rounded hover:bg-fog disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = parseInt(pageInput, 10);
              if (!Number.isNaN(parsed)) {
                setCurrentPage(Math.min(numPages, Math.max(1, parsed)));
              }
            }}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              aria-label="Page number"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              className="w-10 h-7 text-center bg-sheet border border-rule rounded text-xs tabular-nums"
            />
            <span className="text-slate tabular-nums">/ {numPages}</span>
          </form>
          <button
            type="button"
            disabled={currentPage >= numPages}
            onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
            aria-label="Next PDF page"
            className="p-1 rounded hover:bg-fog disabled:opacity-40"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-slate absolute left-2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search in PDF..."
              aria-label="Search in PDF"
              className="h-7 pl-7 pr-2 w-36 sm:w-44 bg-sheet border border-rule rounded text-xs outline-none"
            />
          </div>
          {searchQuery && (
            <span className="text-[11px] text-slate tabular-nums">
              {searchMatches.length} page(s)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
            aria-label="Zoom out PDF"
            className="p-1 rounded hover:bg-fog"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-11 text-center font-mono text-[11px] tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(3, Number((s + 0.15).toFixed(2))))}
            aria-label="Zoom in PDF"
            className="p-1 rounded hover:bg-fog"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setContinuousMode((c) => !c)}
            aria-label="Toggle continuous or single page mode"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 ${
              continuousMode ? "bg-ink text-sheet border-ink" : "border-rule text-slate hover:text-ink"
            }`}
          >
            <Columns className="w-3 h-3" />
            <span>{continuousMode ? "Continuous" : "Single"}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowThumbs((t) => !t)}
            aria-label="Toggle page thumbnails strip"
            className={`p-1 rounded ${showThumbs ? "bg-ink text-sheet" : "hover:bg-fog text-slate"}`}
            title="Pages strip"
          >
            <Grid className="w-3.5 h-3.5" />
          </button>
          {outline.length > 0 && (
            <button
              type="button"
              onClick={() => setShowOutline((o) => !o)}
              aria-label="Toggle bookmarks outline"
              className={`p-1 rounded ${showOutline ? "bg-ink text-sheet" : "hover:bg-fog text-slate"}`}
              title="Bookmarks"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setNightMode((n) => !n)}
            aria-label="Toggle PDF night mode"
            className={`p-1 rounded ${nightMode ? "bg-ink text-sheet" : "hover:bg-fog text-slate"}`}
            title="Night mode"
          >
            {nightMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 flex overflow-hidden">
        {showThumbs && (
          <div className="w-28 border-r border-rule bg-fog/50 overflow-y-auto p-2 space-y-1.5 text-xs shrink-0">
            {Array.from({ length: numPages }, (_, i) => i + 1).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setCurrentPage(p)}
                className={`w-full py-2 px-2 rounded border text-center tabular-nums ${
                  currentPage === p
                    ? "bg-ink text-sheet border-ink font-semibold"
                    : searchMatches.includes(p)
                      ? "bg-marigold/15 border-marigold text-ink"
                      : "bg-sheet border-rule text-slate hover:text-ink"
                }`}
              >
                Page {p}
              </button>
            ))}
          </div>
        )}

        {showOutline && outline.length > 0 && (
          <div className="w-56 border-r border-rule bg-fog/50 overflow-y-auto p-2.5 space-y-1 text-xs shrink-0">
            <div className="font-semibold text-ink mb-1.5">Outline</div>
            {outline.map((entry, idx) => (
              <button
                key={idx}
                type="button"
                onClick={async () => {
                  if (Array.isArray(entry.dest) && entry.dest[0]) {
                    try {
                      const pageIndex = await pdfDoc.getPageIndex(entry.dest[0]);
                      setCurrentPage(pageIndex + 1);
                    } catch {
                      // ignore invalid destination
                    }
                  }
                }}
                className="w-full text-left px-2 py-1 rounded hover:bg-sheet text-slate hover:text-ink truncate"
                title={entry.title}
              >
                {entry.title}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-auto bg-fog p-4 flex flex-col items-center gap-4">
          {pagesToShow.map((p) => (
            <div key={p} className="shadow-md bg-white rounded overflow-hidden">
              <canvas
                ref={(el) => {
                  if (el) canvasRefs.current.set(p, el);
                  else canvasRefs.current.delete(p);
                }}
                style={nightMode ? { filter: "invert(0.9) hue-rotate(180deg)" } : undefined}
              />
            </div>
          ))}

          {selectedPageText && (
            <details className="w-full max-w-2xl bg-sheet border border-rule rounded p-2.5 text-xs">
              <summary className="cursor-pointer text-slate font-medium">
                Selectable page text (Page {currentPage})
              </summary>
              <p className="mt-2 whitespace-pre-wrap select-text text-ink leading-relaxed">
                {selectedPageText}
              </p>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

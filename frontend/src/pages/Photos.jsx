import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Image as ImageIcon,
  Video,
  Play,
  CheckSquare,
  Square,
  Download,
  FolderInput,
  Star,
  Trash2,
  Calendar,
  Filter,
  RefreshCw,
  FolderPlus,
  X,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { PreviewOverlay } from "../features/preview/PreviewOverlay";
import { useThumbnail } from "../features/media/useThumbnail";
import { calculateJustifiedLayout, aspectRatioCache } from "../features/photos/justifiedLayout";
import { driveApi, authApi } from "../lib/api";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";

const ENABLE_ALBUMS = false; // Hidden-by-flag slot for future albums

/**
 * Parses date for timeline grouping
 */
function getItemDate(item) {
  const dateStr = item.taken_at || item.created_at;
  return dateStr ? new Date(dateStr) : new Date();
}

function getDayKey(date) {
  return date.toISOString().split("T")[0]; // "YYYY-MM-DD"
}

function getMonthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`; // "YYYY-MM"
}

function formatMonthHeading(monthKey) {
  const [year, month] = monthKey.split("-");
  const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1);
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function formatDayHeading(dayKey) {
  const d = new Date(dayKey + "T00:00:00");
  const today = new Date();
  const todayKey = getDayKey(today);

  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getDayKey(yesterday);

  if (dayKey === todayKey) return "Today";
  if (dayKey === yesterdayKey) return "Yesterday";

  return d.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
  });
}

export default function Photos() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [files, setFiles] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filters
  const [mediaFilter, setMediaFilter] = useState("all"); // "all" | "photos" | "videos" | "favorites"
  const [selectedYear, setSelectedYear] = useState("all");

  // Selection
  const [selectedIds, setSelectedIds] = useState(new Set());
  const lastSelectedIdRef = useRef(null);

  // Dialogs & Undo
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [undoToast, setUndoToast] = useState(null);

  // Container width measurement for justified layout
  const containerRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(1000);

  // Scrubber state
  const [scrubberActive, setScrubberActive] = useState(false);
  const [scrubberLabel, setScrubberLabel] = useState("");
  const monthSectionRefs = useRef(new Map());

  // Measure container width
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setContainerWidth(Math.floor(entry.contentRect.width) - 16); // padding allowance
        }
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // Fetch photos & videos
  const fetchMedia = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const token = authApi.getToken();
      let url = "/api/files?media_type=media&limit=1000";
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to load photos");
      const data = await res.json();
      setFiles(data.files || []);
    } catch (err) {
      setError(err.message || "Failed to load photos");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMedia();
  }, [fetchMedia]);

  // Extract distinct years for year filter
  const availableYears = useMemo(() => {
    const years = new Set();
    files.forEach((f) => {
      const d = getItemDate(f);
      years.add(String(d.getFullYear()));
    });
    return Array.from(years).sort().reverse();
  }, [files]);

  // Filtered list
  const filteredFiles = useMemo(() => {
    return files.filter((f) => {
      const isVideo = f.mime_type?.startsWith("video/") || f.name.match(/\.(mp4|mov|webm|mkv)$/i);
      const isImage = f.mime_type?.startsWith("image/") || f.name.match(/\.(jpg|jpeg|png|webp|gif|heic)$/i);

      if (mediaFilter === "photos" && !isImage) return false;
      if (mediaFilter === "videos" && !isVideo) return false;
      if (mediaFilter === "favorites" && !f.is_favorite) return false;

      if (selectedYear !== "all") {
        const d = getItemDate(f);
        if (String(d.getFullYear()) !== selectedYear) return false;
      }

      return true;
    });
  }, [files, mediaFilter, selectedYear]);

  // Group items by Month -> Day
  const timelineGroups = useMemo(() => {
    const monthsMap = new Map();

    filteredFiles.forEach((file) => {
      const date = getItemDate(file);
      const monthKey = getMonthKey(date);
      const dayKey = getDayKey(date);

      if (!monthsMap.has(monthKey)) {
        monthsMap.set(monthKey, new Map());
      }
      const daysMap = monthsMap.get(monthKey);
      if (!daysMap.has(dayKey)) {
        daysMap.set(dayKey, []);
      }
      daysMap.get(dayKey).push(file);
    });

    // Sort months descending
    const sortedMonths = Array.from(monthsMap.keys()).sort().reverse();

    return sortedMonths.map((mKey) => {
      const daysMap = monthsMap.get(mKey);
      const sortedDays = Array.from(daysMap.keys()).sort().reverse();

      const days = sortedDays.map((dKey) => {
        const dayItems = daysMap.get(dKey);
        // Calculate justified layout for this day's items
        const justifiedRows = calculateJustifiedLayout(dayItems, containerWidth, 200, 2);
        return {
          dayKey: dKey,
          label: formatDayHeading(dKey),
          items: dayItems,
          rows: justifiedRows,
        };
      });

      return {
        monthKey: mKey,
        label: formatMonthHeading(mKey),
        days,
      };
    });
  }, [filteredFiles, containerWidth]);

  // Selection handlers
  const handleItemSelect = useCallback((fileId, event) => {
    event?.stopPropagation();

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        next.add(fileId);
      }
      return next;
    });
    lastSelectedIdRef.current = fileId;
  }, []);

  const handleSelectDay = useCallback((dayItems) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = dayItems.every((it) => next.has(it.id));
      if (allSelected) {
        dayItems.forEach((it) => next.delete(it.id));
      } else {
        dayItems.forEach((it) => next.add(it.id));
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Open Preview
  const handleOpenPreview = useCallback(
    (fileId) => {
      const newParams = new URLSearchParams(searchParams);
      newParams.set("preview", fileId);
      setSearchParams(newParams);
    },
    [searchParams, setSearchParams]
  );

  // Bulk actions
  const handleBulkDownload = async () => {
    const token = authApi.getToken();
    selectedIds.forEach((id) => {
      const file = files.find((f) => f.id === id);
      if (file) {
        const a = document.createElement("a");
        a.href = `/api/files/${id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    });
  };

  const handleBulkDelete = async () => {
    const count = selectedIds.size;
    if (confirm(`Move ${count} selected item${count > 1 ? "s" : ""} to Trash?`)) {
      try {
        for (const id of selectedIds) {
          await driveApi.deleteFile(id);
        }
        setUndoToast({
          message: `${count} item${count > 1 ? "s" : ""} moved to trash`,
          onUndo: async () => {
            fetchMedia();
          },
        });
        setSelectedIds(new Set());
        fetchMedia();
      } catch (err) {
        alert("Failed to delete items: " + err.message);
      }
    }
  };

  // Scrubber Jump
  const jumpToMonth = (monthKey) => {
    const el = monthSectionRefs.current.get(monthKey);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <AppShell activeNav="photos">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden relative">
        {/* Photos Header Toolbar */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0 z-10">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-ink">Photos & Videos</h1>
            <span className="text-xs text-slate tabular-nums">({filteredFiles.length})</span>
          </div>

          {/* Filter Chips */}
          <div className="flex items-center gap-1.5 text-xs">
            {["all", "photos", "videos", "favorites"].map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setMediaFilter(filter)}
                className={`px-3 py-1 rounded-btn font-medium capitalize transition-colors ${
                  mediaFilter === filter
                    ? "bg-ink text-sheet"
                    : "bg-fog text-slate hover:text-ink hover:bg-rule/40"
                }`}
              >
                {filter}
              </button>
            ))}

            {/* Year Selector */}
            {availableYears.length > 0 && (
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="ml-2 bg-fog border border-rule rounded-btn px-2 py-1 text-xs text-ink focus:outline-none"
              >
                <option value="all">All Years</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            )}

            {ENABLE_ALBUMS && (
              <button
                type="button"
                className="ml-2 flex items-center gap-1 px-2.5 py-1 bg-fog hover:bg-rule/40 rounded-btn text-xs text-ink"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Albums</span>
              </button>
            )}
          </div>
        </div>

        {/* Selection Bar (Appears when items are selected) */}
        {selectedIds.size > 0 && (
          <div className="h-11 bg-ink text-sheet px-6 flex items-center justify-between z-20 shrink-0 shadow">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={clearSelection}
                className="text-sheet/70 hover:text-sheet underline ml-2"
              >
                Clear
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleBulkDownload}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
                title="Download selected"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMoveDialog(true)}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
                title="Move to folder"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Move</span>
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="p-1.5 hover:bg-fault rounded text-sheet flex items-center gap-1 text-xs transition-colors"
                title="Delete selected"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </div>
          </div>
        )}

        {/* Timeline Grid Content */}
        <div ref={containerRef} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 relative">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate gap-2">
              <RefreshCw className="w-6 h-6 animate-spin text-slate" />
              <span className="text-xs">Loading photos & videos...</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate gap-2">
              <span className="text-sm font-semibold text-fault">{error}</span>
              <button
                type="button"
                onClick={fetchMedia}
                className="px-3 py-1 bg-sheet border border-rule rounded-btn text-xs text-ink hover:bg-fog"
              >
                Retry
              </button>
            </div>
          ) : filteredFiles.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <ImageIcon className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">No photos yet</h3>
              <p className="text-xs text-slate">
                Upload images or videos and they will appear here, sorted by the date they were taken.
              </p>
            </div>
          ) : (
            <div className="space-y-8 pr-6">
              {timelineGroups.map((monthGroup) => (
                <section
                  key={monthGroup.monthKey}
                  ref={(el) => {
                    if (el) monthSectionRefs.current.set(monthGroup.monthKey, el);
                    else monthSectionRefs.current.delete(monthGroup.monthKey);
                  }}
                  className="space-y-6"
                >
                  {/* Month Heading */}
                  <h2 className="text-base font-semibold text-ink sticky top-0 bg-fog/90 backdrop-blur py-1 z-10">
                    {monthGroup.label}
                  </h2>

                  {/* Days */}
                  {monthGroup.days.map((dayGroup) => {
                    const allDaySelected = dayGroup.items.every((it) => selectedIds.has(it.id));

                    return (
                      <div key={dayGroup.dayKey} className="space-y-2">
                        {/* Day Header */}
                        <div className="flex items-center justify-between text-xs text-slate py-1 border-b border-rule/50">
                          <span className="font-medium text-ink">{dayGroup.label}</span>
                          <button
                            type="button"
                            onClick={() => handleSelectDay(dayGroup.items)}
                            className="hover:text-ink transition-colors"
                          >
                            {allDaySelected ? "Deselect day" : "Select all in this day"}
                          </button>
                        </div>

                        {/* Justified Photo Rows */}
                        <div className="space-y-[2px]">
                          {dayGroup.rows.map((row, rIdx) => (
                            <div
                              key={rIdx}
                              className="flex gap-[2px] items-center"
                              style={{ height: `${row.rowHeight}px` }}
                            >
                              {row.items.map((item) => (
                                <PhotoTile
                                  key={item.id}
                                  item={item}
                                  width={item.width}
                                  height={item.height}
                                  isSelected={selectedIds.has(item.id)}
                                  onSelect={(e) => handleItemSelect(item.id, e)}
                                  onClick={() => handleOpenPreview(item.id)}
                                />
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          )}

          {/* Timeline Scrubber on Right Edge */}
          {timelineGroups.length > 1 && (
            <div
              className="fixed right-2 top-28 bottom-12 w-6 flex flex-col justify-center items-center gap-1 z-20 text-[10px] text-slate select-none"
              onMouseEnter={() => setScrubberActive(true)}
              onMouseLeave={() => setScrubberActive(false)}
            >
              {timelineGroups.map((mg) => (
                <button
                  key={mg.monthKey}
                  type="button"
                  onClick={() => jumpToMonth(mg.monthKey)}
                  onMouseEnter={() => setScrubberLabel(mg.label)}
                  className="w-2.5 h-2.5 rounded-full bg-rule hover:bg-ink transition-all hover:scale-125"
                  title={mg.label}
                />
              ))}

              {scrubberActive && scrubberLabel && (
                <div className="absolute right-8 bg-ink text-sheet text-xs px-2 py-1 rounded shadow whitespace-nowrap pointer-events-none">
                  {scrubberLabel}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Preview Overlay */}
      <PreviewOverlay
        items={filteredFiles}
        onItemDeleted={(id) => {
          setFiles((prev) => prev.filter((f) => f.id !== id));
        }}
        onItemUpdated={(updated) => {
          setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
        }}
      />

      {/* Move Dialog */}
      <MoveDialog
        isOpen={showMoveDialog}
        itemIds={Array.from(selectedIds)}
        onClose={() => setShowMoveDialog(false)}
        onMoved={() => {
          setShowMoveDialog(false);
          setSelectedIds(new Set());
          fetchMedia();
        }}
      />

      {/* Undo Toast */}
      {undoToast && (
        <UndoToast
          message={undoToast.message}
          onUndo={undoToast.onUndo}
          onClose={() => setUndoToast(null)}
        />
      )}
    </AppShell>
  );
}

/**
 * Justified PhotoTile Component
 * Natural aspect ratio, 2px gap, 0 rounded cards, no hover lift.
 */
function PhotoTile({ item, width, height, isSelected, onSelect, onClick }) {
  const isVideo = item.mime_type?.startsWith("video/") || item.name.match(/\.(mp4|mov|webm|mkv)$/i);
  const { blobUrl } = useThumbnail(item);

  const handleImageLoad = (e) => {
    const { naturalWidth, naturalHeight } = e.target;
    if (naturalWidth && naturalHeight && naturalHeight > 0) {
      aspectRatioCache.set(item.id, naturalWidth / naturalHeight);
    }
  };

  return (
    <div
      onClick={onClick}
      style={{ width: `${width}px`, height: `${height}px` }}
      className={`relative group bg-sheet overflow-hidden cursor-pointer select-none ${
        isSelected ? "ring-2 ring-ink ring-inset" : ""
      }`}
    >
      {blobUrl ? (
        <img
          src={blobUrl}
          alt={item.name}
          onLoad={handleImageLoad}
          className="w-full h-full object-cover transition-opacity duration-200"
          loading="lazy"
        />
      ) : (
        <div className="w-full h-full bg-fog flex items-center justify-center">
          {isVideo ? (
            <Video className="w-6 h-6 text-slate/40 stroke-1" />
          ) : (
            <ImageIcon className="w-6 h-6 text-slate/40 stroke-1" />
          )}
        </div>
      )}

      {/* Video Indicator: duration badge & small play glyph */}
      {isVideo && (
        <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 bg-ink/70 backdrop-blur-sm text-sheet text-[10px] font-medium px-1.5 py-0.5 rounded-[2px]">
          <Play className="w-2.5 h-2.5 fill-sheet" />
          <span>Video</span>
        </div>
      )}

      {/* Selection Checkbox (hover or touch or if already selected) */}
      <button
        type="button"
        onClick={onSelect}
        className={`absolute top-1.5 left-1.5 p-1 rounded transition-opacity ${
          isSelected
            ? "opacity-100 text-ink bg-sheet shadow"
            : "opacity-0 group-hover:opacity-100 text-sheet/90 bg-ink/50 hover:bg-ink/75"
        }`}
        title="Select"
      >
        {isSelected ? (
          <CheckSquare className="w-4 h-4 fill-ink text-sheet" />
        ) : (
          <Square className="w-4 h-4" />
        )}
      </button>
    </div>
  );
}


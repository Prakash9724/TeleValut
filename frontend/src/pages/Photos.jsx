import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  lazy,
} from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Image as ImageIcon,
  Play,
  Check,
  Star,
  Trash2,
  Calendar,
  LayoutList,
  Columns,
  Grid,
  Sparkles,
  X,
  SlidersHorizontal,
  Upload,
  AlertCircle,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import {
  calculateJustifiedLayout,
  calculateMasonryLayout,
  calculateSquareLayout,
  findVisibleDateAnchor,
} from "../features/photos/justifiedLayout";
import { driveApi, getDownloadUrl } from "../lib/api";
import { eventSourceStore } from "../lib/event-source";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";
import { perf } from "../lib/perf";
import { queryClient } from "../lib/query-client";
import {
  selectionStore,
  useIsItemSelected,
  useSelectedCount,
  useSelectedIds,
} from "../lib/selection-store";
import { OptimizedImage } from "../components/optimized-image";
import { SelectionBar } from "../components/selection-bar";
import { preferencesStore } from "../lib/preferences";
import { favoritesStore } from "../lib/features";
import { m, AnimatePresence, motionSpring } from "../lib/motion";

const PreviewOverlay = lazy(() =>
  import("../features/preview/PreviewOverlay").then((m) => ({
    default: m.PreviewOverlay,
  }))
);

// Format helper for video duration (e.g. 125 -> "2:05")
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return null;
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

// Timeline date helpers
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

function formatDayHeading(dayKey) {
  const [year, month, day] = dayKey.split("-").map(Number);
  const d = new Date(year, month - 1, day);
  const today = new Date();
  const todayKey = getDayKey(today);

  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getDayKey(yesterday);

  if (dayKey === todayKey) return "Today";
  if (dayKey === yesterdayKey) return "Yesterday";

  return d.toLocaleDateString("en-US", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
  });
}

function formatMonthHeading(monthKey) {
  const [year, month] = monthKey.split("-");
  const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1);
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export default function Photos() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialPrefs = preferencesStore.get();

  // Layout mode: "rows" | "waterfall" | "square"
  const [layoutMode, setLayoutMode] = useState(initialPrefs.photosLayout || "rows");

  // Density: "comfortable" | "compact" | "month"
  const [density, setDensity] = useState(initialPrefs.photosDensity || "comfortable");

  // Filters ("all" | "photo" | "video" | "favorites")
  const [mediaFilter, setMediaFilter] = useState("all");
  const [selectedYear, setSelectedYear] = useState("all");
  const tabScrollPositionsRef = useRef({});
  const pendingScrollRestoreTabRef = useRef(null);

  // View popover state
  const [isViewPopoverOpen, setIsViewPopoverOpen] = useState(false);
  const viewPopoverRef = useRef(null);

  // Selection
  const selectedIds = useSelectedIds();
  const selectedCount = useSelectedCount();
  const [isSelectionMode, setIsSelectionMode] = useState(false);

  // Dismissed "On this day"
  const todayStr = getDayKey(new Date());
  const [onThisDayDismissed, setOnThisDayDismissed] = useState(() => {
    try {
      return localStorage.getItem("televault_dismissed_on_this_day") === todayStr;
    } catch {
      return false;
    }
  });

  // Dialogs & Undo
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [undoToast, setUndoToast] = useState(null);

  // Scroll Container & Width measurement
  const scrollContainerRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(1000);

  // Floating Date Chip on Scroll
  const [activeScrollDate, setActiveScrollDate] = useState("");
  const [isScrolling, setIsScrolling] = useState(false);
  const scrollTimeoutRef = useRef(null);

  // Scrubber visibility and drag state
  const [isScrubberVisible, setIsScrubberVisible] = useState(false);
  const [isHoveringScrubber, setIsHoveringScrubber] = useState(false);
  const scrubberFadeTimeoutRef = useRef(null);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [scrubberTooltip, setScrubberTooltip] = useState({ visible: false, text: "", top: 0 });

  // Empty state dropzone & upload
  const fileInputRef = useRef(null);
  const [isDraggingOverEmpty, setIsDraggingOverEmpty] = useState(false);

  // Marquee selection state
  const [marquee, setMarquee] = useState(null);
  const isMarqueeActive = Boolean(marquee);
  const tileElementsRef = useRef(new Map());

  // Close view popover on click outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (viewPopoverRef.current && !viewPopoverRef.current.contains(e.target)) {
        setIsViewPopoverOpen(false);
      }
    };
    if (isViewPopoverOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isViewPopoverOpen]);

  // Persist layout & density updates
  const changeLayoutMode = (mode) => {
    setLayoutMode(mode);
    preferencesStore.set({ photosLayout: mode });
  };

  const changeDensity = (newDensity) => {
    setDensity(newDensity);
    preferencesStore.set({ photosDensity: newDensity });
  };

  // Measure container width accurately with ResizeObserver
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        // Account for horizontal padding (32px total)
        const width = Math.max(300, Math.floor(entry.contentRect.width - 32));
        setContainerWidth(width);
      }
    });

    ro.observe(el);
    setContainerWidth(Math.max(300, Math.floor(el.clientWidth - 32)));

    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__photos_mount_time = performance.now();
    }
  }, []);

  // 1. Fetch Main Photos via TanStack Query
  const {
    data: photosData,
    isLoading,
    isError,
    error: photosError,
    refetch: refetchPhotos,
  } = useQuery({
    queryKey: ["photos", mediaFilter, selectedYear],
    queryFn: async ({ signal }) => {
      perf.mark("photos-fetch-start");
      const res = await driveApi.getPhotos({
        limit: 200,
        category: mediaFilter === "favorites" ? "all" : mediaFilter,
        favorites: mediaFilter === "favorites",
        year: selectedYear !== "all" ? parseInt(selectedYear, 10) : undefined,
        signal,
      });
      requestAnimationFrame(() => {
        perf.measure("photos-fetch", "photos-fetch-start");
      });
      return res;
    },
    staleTime: 30 * 1000,
  });

  const { data: countsData } = useQuery({
    queryKey: ["photos", "category-counts"],
    queryFn: ({ signal }) => driveApi.getCategoryCounts(null, { signal }),
    staleTime: 30 * 1000,
  });

  const allFiles = useMemo(() => photosData?.files || [], [photosData]);

  // Live updates when media upload finishes or import indexes items
  useEffect(() => {
    const handleUploaded = (e) => {
      const file = e.detail?.file;
      const isMedia =
        file?.category === "photo" ||
        file?.category === "video" ||
        file?.mime_type?.startsWith("image/") ||
        file?.mime_type?.startsWith("video/");
      if (isMedia) {
        refetchPhotos();
        queryClient.invalidateQueries({ queryKey: ["photos", "category-counts"] });
      }
    };

    window.addEventListener("tv:file-uploaded", handleUploaded);
    const unsubStorage = eventSourceStore.subscribe("storage.changed", () => {
      refetchPhotos();
      queryClient.invalidateQueries({ queryKey: ["photos", "category-counts"] });
    });

    return () => {
      window.removeEventListener("tv:file-uploaded", handleUploaded);
      unsubStorage();
    };
  }, [refetchPhotos]);

  const handleSelectMediaFilter = useCallback(
    (nextFilter) => {
      if (nextFilter === mediaFilter) return;
      const el = scrollContainerRef.current;
      if (el) {
        tabScrollPositionsRef.current[mediaFilter] = el.scrollTop;
      }
      pendingScrollRestoreTabRef.current = nextFilter;
      setMediaFilter(nextFilter);
    },
    [mediaFilter]
  );

  // 2. Fetch "On This Day" Items (photos from same month & day in previous years)
  const { data: onThisDayData } = useQuery({
    queryKey: ["photos", "on-this-day"],
    queryFn: async () => {
      const res = await driveApi.getPhotos({ onThisDay: true, limit: 30 });
      return res?.files || [];
    },
    staleTime: 5 * 60 * 1000,
  });

  const onThisDayItems = useMemo(() => onThisDayData || [], [onThisDayData]);

  // Dismiss "On This Day" handler
  const handleDismissOnThisDay = () => {
    setOnThisDayDismissed(true);
    try {
      localStorage.setItem("televault_dismissed_on_this_day", todayStr);
    } catch {
      // ignore
    }
  };

  // Server handles category & favorites filtering
  const filteredFiles = allFiles;

  useEffect(() => {
    if (isLoading || pendingScrollRestoreTabRef.current !== mediaFilter) return;
    const savedTop = tabScrollPositionsRef.current[mediaFilter] ?? 0;
    pendingScrollRestoreTabRef.current = null;
    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = savedTop;
      }
    });
  }, [mediaFilter, isLoading, allFiles.length]);

  // Available years for Year Picker
  const availableYears = useMemo(() => {
    const years = new Set();
    allFiles.forEach((file) => {
      const d = getItemDate(file);
      years.add(d.getFullYear());
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [allFiles]);

  // Target sizes based on density setting (Comfortable = 200px, Compact = 140px, Month = 72px)
  const targetMetrics = useMemo(() => {
    switch (density) {
      case "month":
        return { justifiedHeight: 72, masonryWidth: 90, squareSize: 72 };
      case "compact":
        return { justifiedHeight: 140, masonryWidth: 160, squareSize: 120 };
      case "comfortable":
      default:
        return { justifiedHeight: 200, masonryWidth: 240, squareSize: 180 };
    }
  }, [density]);

  // Timeline Groups & Layouts Computation
  const timelineData = useMemo(() => {
    if (filteredFiles.length === 0) return { groups: [], allItems: [], groupOffsets: [] };

    // Grouping: Month Overview groups by month, otherwise by day
    const isMonthGrouping = density === "month";
    const groupMap = new Map();

    filteredFiles.forEach((file) => {
      const d = getItemDate(file);
      const key = isMonthGrouping ? getMonthKey(d) : getDayKey(d);
      if (!groupMap.has(key)) {
        groupMap.set(key, []);
      }
      groupMap.get(key).push(file);
    });

    const groups = [];
    let currentTop = 0;
    const groupOffsets = [];
    const allOrderedItems = [];

    groupMap.forEach((items, groupKey) => {
      // Sort chronologically descending
      items.sort((a, b) => getItemDate(b).getTime() - getItemDate(a).getTime());
      allOrderedItems.push(...items);

      // Detect duplicates inside day group
      let duplicateCount = 0;
      const seenHashes = new Set();
      items.forEach((it) => {
        const sig = it.sha256 || `${it.size}_${it.name.slice(0, 10)}`;
        if (seenHashes.has(sig)) duplicateCount++;
        else seenHashes.add(sig);
      });

      // Calculate layout for this group
      let layoutResult;
      const HEADER_HEIGHT = 40; // px for sticky group header
      const GROUP_SPACING = 30; // 28-32px spacing between groups

      if (layoutMode === "waterfall") {
        layoutResult = calculateMasonryLayout(
          items,
          containerWidth,
          targetMetrics.masonryWidth,
          2
        );
      } else if (layoutMode === "square") {
        layoutResult = calculateSquareLayout(
          items,
          containerWidth,
          targetMetrics.squareSize,
          2
        );
      } else {
        // Justified Rows (default)
        const rows = calculateJustifiedLayout(
          items,
          containerWidth,
          targetMetrics.justifiedHeight,
          2
        );
        const totalHeight = rows.reduce((acc, r) => acc + r.rowHeight + 2, 0);
        layoutResult = { rows, totalHeight };
      }

      const blockHeight = layoutResult.totalHeight + HEADER_HEIGHT + GROUP_SPACING;
      groupOffsets.push({
        key: groupKey,
        top: currentTop,
        bottom: currentTop + blockHeight,
      });

      groups.push({
        key: groupKey,
        label: isMonthGrouping ? formatMonthHeading(groupKey) : formatDayHeading(groupKey),
        isMonth: isMonthGrouping,
        items,
        duplicateCount,
        layout: layoutResult,
        height: blockHeight,
        top: currentTop,
      });

      currentTop += blockHeight;
    });

    return { groups, allItems: allOrderedItems, groupOffsets, totalHeight: currentTop };
  }, [filteredFiles, density, layoutMode, containerWidth, targetMetrics]);

  useEffect(() => {
    if (timelineData.groups.length > 0 && typeof window !== "undefined") {
      window.__first_photo_visible_time = performance.now();
    }
  }, [timelineData.groups]);

  // Virtualizer for timeline groups with tuned overscan for smooth 60fps scrolling
  const virtualizer = useVirtualizer({
    count: timelineData.groups.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => timelineData.groups[index]?.height || 260,
    overscan: 6,
  });

  // Preserve scroll anchor when switching layout or density
  const anchorRef = useRef(null);
  const handleLayoutOrDensitySwitch = (switchFn) => {
    const el = scrollContainerRef.current;
    if (el) {
      const anchorKey = findVisibleDateAnchor(timelineData.groupOffsets, el.scrollTop);
      anchorRef.current = anchorKey;
    }
    React.startTransition(() => {
      switchFn();
    });
  };

  useEffect(() => {
    if (anchorRef.current && scrollContainerRef.current) {
      const targetGroup = timelineData.groups.find((g) => g.key === anchorRef.current);
      if (targetGroup) {
        scrollContainerRef.current.scrollTop = targetGroup.top;
      }
      anchorRef.current = null;
    }
  }, [timelineData.groups]);

  // Track active date while scrolling & calculate progress
  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    setIsScrolling(true);
    setIsScrubberVisible(true);

    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => setIsScrolling(false), 800);

    if (scrubberFadeTimeoutRef.current) clearTimeout(scrubberFadeTimeoutRef.current);
    scrubberFadeTimeoutRef.current = setTimeout(() => {
      setIsScrubberVisible(false);
    }, 1500);

    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll > 0) {
      setScrollProgress(el.scrollTop / maxScroll);
    }

    const activeKey = findVisibleDateAnchor(timelineData.groupOffsets, el.scrollTop);
    if (activeKey) {
      const group = timelineData.groups.find((g) => g.key === activeKey);
      if (group) setActiveScrollDate(group.label);
    }
  }, [timelineData]);

  // Ctrl/Cmd + Wheel zoom to cycle density on the scroll container
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const onWheel = (e) => {
      // ONLY intercept if Ctrl/Cmd is explicitly held (touchpad pinch-to-zoom or Ctrl+scroll)
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const delta = e.deltaY;
        if (delta > 40) {
          if (density === "comfortable") handleLayoutOrDensitySwitch(() => changeDensity("compact"));
          else if (density === "compact") handleLayoutOrDensitySwitch(() => changeDensity("month"));
        } else if (delta < -40) {
          if (density === "month") handleLayoutOrDensitySwitch(() => changeDensity("compact"));
          else if (density === "compact") handleLayoutOrDensitySwitch(() => changeDensity("comfortable"));
        }
      }
      // Standard 2-finger touchpad vertical scroll is NEVER intercepted — handled natively at 60fps
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [density, timelineData]);

  // Scrubber rail checkpoints (human readable e.g. "Nov 2026", "2025")
  const scrubberItems = useMemo(() => {
    if (!timelineData.groups.length) return [];
    const seen = new Set();
    const result = [];

    timelineData.groups.forEach((g) => {
      const [year, month] = g.key.split("-");
      const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1);
      const isCurrentYear = new Date().getFullYear() === parseInt(year, 10);
      const label = isCurrentYear
        ? d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
        : year;

      if (!seen.has(label)) {
        seen.add(label);
        result.push({
          label,
          groupKey: g.key,
          top: g.top,
          fullLabel: g.label,
        });
      }
    });

    return result.slice(0, 10);
  }, [timelineData.groups]);

  const handleScrubberJump = (top) => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top,
        behavior: "smooth",
      });
    }
  };

  // Selection actions
  const handleSelectDay = useCallback((dayItems) => {
    const allSelected = dayItems.every((it) => selectionStore.isSelected(it.id));
    if (allSelected) {
      dayItems.forEach((it) => {
        if (selectionStore.isSelected(it.id)) selectionStore.toggle(it.id);
      });
    } else {
      dayItems.forEach((it) => {
        if (!selectionStore.isSelected(it.id)) selectionStore.toggle(it.id);
      });
    }
  }, []);

  const handleSelectAll = useCallback(() => {
    if (selectedCount === filteredFiles.length && filteredFiles.length > 0) {
      selectionStore.clear();
    } else {
      selectionStore.selectAll(filteredFiles);
    }
  }, [selectedCount, filteredFiles]);

  const handleDeleteSelected = async () => {
    const ids = selectionStore.getSelectedIds();
    if (ids.length === 0) return;
    if (confirm(`Move ${ids.length} selected ${ids.length === 1 ? "item" : "items"} to Trash?`)) {
      try {
        await Promise.all(ids.map((id) => driveApi.deleteFile(id)));
        selectionStore.clear();
        queryClient.invalidateQueries({ queryKey: ["photos"] });
      } catch (err) {
        alert("Failed to delete items: " + err.message);
      }
    }
  };

  const handleFavoriteSelected = () => {
    const ids = selectionStore.getSelectedIds();
    ids.forEach((id) => {
      const it = filteredFiles.find((f) => f.id === id);
      if (it && !favoritesStore.isFavorite(id)) {
        favoritesStore.toggle(it);
      }
    });
    selectionStore.clear();
    queryClient.invalidateQueries({ queryKey: ["photos"] });
  };

  const handleDownloadSelected = () => {
    const ids = selectionStore.getSelectedIds();
    ids.forEach((id) => {
      const it = filteredFiles.find((f) => f.id === id);
      if (it) {
        const link = document.createElement("a");
        link.href = getDownloadUrl(it.id);
        link.download = it.name;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    });
  };

  // Upload handler for empty state
  const handleFileInputChange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    for (const f of files) {
      await driveApi.uploadFile(f, null);
    }
    queryClient.invalidateQueries({ queryKey: ["photos"] });
  };

  const handleEmptyAreaDrop = async (e) => {
    e.preventDefault();
    setIsDraggingOverEmpty(false);
    const files = Array.from(e.dataTransfer.files || []).filter(
      (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
    );
    if (!files.length) return;
    for (const f of files) {
      await driveApi.uploadFile(f, null);
    }
    queryClient.invalidateQueries({ queryKey: ["photos"] });
  };

  // Marquee Selection handlers (Desktop) with 6px threshold
  const marqueeStartRef = useRef(null);

  const handleMouseDownOnWorkspace = (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button, a, input, select, [data-photo-tile]")) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top + container.scrollTop;

    marqueeStartRef.current = { startX, startY };
  };

  const handleMouseMoveOnWorkspace = (e) => {
    if (!marqueeStartRef.current || !scrollContainerRef.current) return;
    const container = scrollContainerRef.current;
    const rect = container.getBoundingClientRect();
    const currentX = e.clientX - rect.left;
    const currentY = e.clientY - rect.top + container.scrollTop;

    const { startX, startY } = marqueeStartRef.current;
    const dx = Math.abs(currentX - startX);
    const dy = Math.abs(currentY - startY);

    // Require at least 6px movement before activating marquee so resting touchpad fingers don't trigger selection
    if (dx < 6 && dy < 6 && !marquee) return;

    setMarquee({ startX, startY, currentX, currentY });

    const boxLeft = Math.min(startX, currentX);
    const boxRight = Math.max(startX, currentX);
    const boxTop = Math.min(startY, currentY);
    const boxBottom = Math.max(startY, currentY);

    tileElementsRef.current.forEach((el, id) => {
      if (!el) return;
      const tRect = el.getBoundingClientRect();
      const tLeft = tRect.left - rect.left;
      const tRight = tLeft + tRect.width;
      const tTop = tRect.top - rect.top + container.scrollTop;
      const tBottom = tTop + tRect.height;

      const intersects =
        tLeft < boxRight && tRight > boxLeft && tTop < boxBottom && tBottom > boxTop;

      if (intersects && !selectionStore.isSelected(id)) {
        selectionStore.toggle(id);
      }
    });
  };

  const handleMouseUpOnWorkspace = () => {
    marqueeStartRef.current = null;
    if (marquee) setMarquee(null);
  };

  // Open Preview
  const handleOpenPhoto = useCallback(
    (item) => {
      const newParams = new URLSearchParams(searchParams);
      newParams.set("preview", item.id);
      setSearchParams(newParams);
    },
    [searchParams, setSearchParams]
  );

  return (
    <AppShell currentSection="photos">
      <div
        className="flex-1 flex flex-col bg-sheet overflow-hidden relative select-none"
        onMouseDown={handleMouseDownOnWorkspace}
        onMouseMove={handleMouseMoveOnWorkspace}
        onMouseUp={handleMouseUpOnWorkspace}
      >
        {/* Step 3: Refactored Single Clean Top Bar */}
        <header className="h-12 border-b border-rule px-4 sm:px-6 flex items-center justify-between gap-3 bg-sheet/95 backdrop-blur shrink-0 z-20">
          {/* Left: Section Title + Segmented Filter */}
          <div className="flex items-center gap-2 sm:gap-4 overflow-x-auto scrollbar-none">
            <h1 className="text-base font-semibold text-ink shrink-0">Photos</h1>

            {/* Desktop Segmented Filter */}
            <div className="hidden sm:flex items-center border border-rule rounded-btn p-0.5 bg-fog text-xs font-medium shrink-0 relative">
              <button
                type="button"
                onClick={() => handleSelectMediaFilter("all")}
                className={`relative px-2.5 py-1 rounded transition-colors flex items-center gap-1 ${
                  mediaFilter === "all" ? "text-ink font-semibold" : "text-slate hover:text-ink"
                }`}
              >
                {mediaFilter === "all" && (
                  <m.div
                    layoutId="photos-filter-pill"
                    className="absolute inset-0 bg-sheet shadow-xs rounded"
                    transition={motionSpring}
                  />
                )}
                <span className="relative z-10">All</span>
                {typeof countsData?.media_total === "number" && (
                  <span className="relative z-10 text-[10px] text-slate tabular-nums">
                    {countsData.media_total.toLocaleString()}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSelectMediaFilter("photo")}
                className={`relative px-2.5 py-1 rounded transition-colors flex items-center gap-1 ${
                  mediaFilter === "photo" ? "text-ink font-semibold" : "text-slate hover:text-ink"
                }`}
              >
                {mediaFilter === "photo" && (
                  <m.div
                    layoutId="photos-filter-pill"
                    className="absolute inset-0 bg-sheet shadow-xs rounded"
                    transition={motionSpring}
                  />
                )}
                <span className="relative z-10">Photos</span>
                {typeof countsData?.counts?.photo === "number" && (
                  <span className="relative z-10 text-[10px] text-slate tabular-nums">
                    {countsData.counts.photo.toLocaleString()}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSelectMediaFilter("video")}
                className={`relative px-2.5 py-1 rounded transition-colors flex items-center gap-1 ${
                  mediaFilter === "video" ? "text-ink font-semibold" : "text-slate hover:text-ink"
                }`}
              >
                {mediaFilter === "video" && (
                  <m.div
                    layoutId="photos-filter-pill"
                    className="absolute inset-0 bg-sheet shadow-xs rounded"
                    transition={motionSpring}
                  />
                )}
                <span className="relative z-10">Videos</span>
                {typeof countsData?.counts?.video === "number" && (
                  <span className="relative z-10 text-[10px] text-slate tabular-nums">
                    {countsData.counts.video.toLocaleString()}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSelectMediaFilter("favorites")}
                className={`relative px-2.5 py-1 rounded transition-colors flex items-center gap-1 ${
                  mediaFilter === "favorites" ? "text-ink font-semibold" : "text-slate hover:text-ink"
                }`}
              >
                {mediaFilter === "favorites" && (
                  <m.div
                    layoutId="photos-filter-pill"
                    className="absolute inset-0 bg-sheet shadow-xs rounded"
                    transition={motionSpring}
                  />
                )}
                <Star className="w-3 h-3 text-marigold fill-marigold relative z-10" />
                <span className="relative z-10">Favorites</span>
              </button>
            </div>

            {/* Mobile Filter Dropdown (<640px) */}
            <div className="sm:hidden flex items-center">
              <select
                value={mediaFilter}
                onChange={(e) => handleSelectMediaFilter(e.target.value)}
                className="bg-fog border border-rule rounded-btn px-2 py-1 text-xs text-ink outline-none"
              >
                <option value="all">
                  All Media{typeof countsData?.media_total === "number" ? ` (${countsData.media_total.toLocaleString()})` : ""}
                </option>
                <option value="photo">
                  Photos{typeof countsData?.counts?.photo === "number" ? ` (${countsData.counts.photo.toLocaleString()})` : ""}
                </option>
                <option value="video">
                  Videos{typeof countsData?.counts?.video === "number" ? ` (${countsData.counts.video.toLocaleString()})` : ""}
                </option>
                <option value="favorites">Favorites</option>
              </select>
            </div>
          </div>

          {/* Right: Year Picker, View Popover, Select Button */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Year Picker (visible when >1 year of content) */}
            {availableYears.length > 1 && (
              <div className="flex items-center text-xs text-slate border border-rule rounded-btn px-2 py-1 bg-sheet hover:text-ink shrink-0">
                <Calendar className="w-3.5 h-3.5 mr-1.5 text-slate" />
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="bg-transparent border-none text-ink outline-none cursor-pointer text-xs"
                >
                  <option value="all">All years</option>
                  {availableYears.map((yr) => (
                    <option key={yr} value={yr.toString()}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Single Combined "View" Popover */}
            <div className="relative" ref={viewPopoverRef}>
              <button
                type="button"
                onClick={() => setIsViewPopoverOpen((prev) => !prev)}
                className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-btn border transition-colors ${
                  isViewPopoverOpen
                    ? "bg-fog text-ink border-rule"
                    : "border-rule bg-sheet hover:bg-fog text-slate hover:text-ink"
                }`}
                title="View settings (layout and density)"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate" />
                <span>View</span>
              </button>

              {isViewPopoverOpen && (
                <div className="absolute right-0 mt-1.5 w-52 bg-sheet border border-rule rounded-panel shadow-lg py-2 z-50 text-xs text-ink animate-in fade-in zoom-in-95 duration-100">
                  {/* Layout Section */}
                  <div className="px-3 py-1 text-[11px] font-semibold text-slate">
                    Layout
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeLayoutMode("rows"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      layoutMode === "rows" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <LayoutList className="w-3.5 h-3.5" />
                      <span>Justified rows</span>
                    </div>
                    {layoutMode === "rows" && <Check className="w-3 h-3 text-ink" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeLayoutMode("waterfall"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      layoutMode === "waterfall" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Columns className="w-3.5 h-3.5" />
                      <span>Waterfall</span>
                    </div>
                    {layoutMode === "waterfall" && <Check className="w-3 h-3 text-ink" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeLayoutMode("square"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      layoutMode === "square" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Grid className="w-3.5 h-3.5" />
                      <span>Square grid</span>
                    </div>
                    {layoutMode === "square" && <Check className="w-3 h-3 text-ink" />}
                  </button>

                  <div className="my-1.5 border-t border-rule" />

                  {/* Density Section */}
                  <div className="px-3 py-1 text-[11px] font-semibold text-slate">
                    Density
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeDensity("comfortable"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      density === "comfortable" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <span>Comfortable (200 px)</span>
                    {density === "comfortable" && <Check className="w-3 h-3 text-ink" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeDensity("compact"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      density === "compact" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <span>Compact (140 px)</span>
                    {density === "compact" && <Check className="w-3 h-3 text-ink" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleLayoutOrDensitySwitch(() => changeDensity("month"));
                      setIsViewPopoverOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left ${
                      density === "month" ? "font-semibold text-ink" : "text-slate"
                    }`}
                  >
                    <span>Month overview (72 px)</span>
                    {density === "month" && <Check className="w-3 h-3 text-ink" />}
                  </button>
                </div>
              )}
            </div>

            {/* Select Mode Toggle Button */}
            <button
              type="button"
              onClick={() => {
                if (selectedCount > 0) selectionStore.clear();
                setIsSelectionMode(!isSelectionMode);
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-btn border transition-colors ${
                isSelectionMode || selectedCount > 0
                  ? "bg-marigold text-ink border-marigold font-semibold"
                  : "border-rule hover:bg-fog text-slate hover:text-ink bg-sheet"
              }`}
            >
              {selectedCount > 0 ? `${selectedCount} Selected` : "Select"}
            </button>
          </div>
        </header>

        {/* Main Content Workspace with Right Scrubber */}
        <div className="flex-1 flex overflow-hidden relative">
          {/* Scroll Container with full touchpad 2-finger gesture & momentum scroll support */}
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto overflow-x-hidden relative scroll-momentum"
            style={{
              scrollBehavior: "auto",
              touchAction: "pan-y",
              overscrollBehaviorY: "auto",
            }}
          >
            {/* "On This Day" Banner Strip */}
            {!onThisDayDismissed && onThisDayItems.length > 0 && (
              <section className="mx-4 sm:mx-6 mt-4 p-3 bg-fog/70 border border-rule rounded-[2px] transition-all">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-marigold" />
                    <h3 className="text-xs font-semibold text-ink">
                      On this day in previous years ({onThisDayItems.length})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleDismissOnThisDay}
                    className="p-1 text-slate hover:text-ink rounded transition-colors"
                    title="Dismiss for today"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                  {onThisDayItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleOpenPhoto(item)}
                      className="relative h-20 rounded-[2px] overflow-hidden shrink-0 border border-rule hover:ring-1 hover:ring-marigold transition-all group"
                      style={{
                        aspectRatio: item.aspect_ratio || (item.width && item.height ? item.width / item.height : 1.33),
                      }}
                    >
                      <OptimizedImage
                        file={item}
                        size="sm"
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-0 bg-ink/10 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Step 6: Loading Skeleton State matching layout mode & density */}
            {isLoading && timelineData.groups.length === 0 && (
              <div className="p-4 sm:p-6 space-y-7">
                {[1, 2, 3].map((row) => (
                  <div key={row} className="space-y-2">
                    <div className="h-4 w-32 bg-fog rounded animate-pulse" />
                    <div
                      className="flex gap-[2px] overflow-hidden"
                      style={{ height: `${targetMetrics.justifiedHeight}px` }}
                    >
                      <div className="h-full w-1/4 bg-fog rounded-[2px] animate-pulse" />
                      <div className="h-full w-1/3 bg-fog rounded-[2px] animate-pulse" />
                      <div className="h-full w-1/5 bg-fog rounded-[2px] animate-pulse" />
                      <div className="h-full flex-1 bg-fog rounded-[2px] animate-pulse" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Error State */}
            {!isLoading && isError && timelineData.groups.length === 0 && (
              <div className="h-full min-h-[360px] flex flex-col items-center justify-center p-8 text-center">
                <div className="w-12 h-12 rounded-full bg-fault/10 flex items-center justify-center mb-3">
                  <AlertCircle className="w-6 h-6 text-fault" />
                </div>
                <h3 className="text-sm font-semibold text-ink mb-1">Couldn't load media</h3>
                <p className="text-xs text-slate max-w-sm mb-4">
                  {photosError?.message || "Please check your connection and try again."}
                </p>
                <button
                  type="button"
                  onClick={() => refetchPhotos()}
                  className="px-3.5 py-2 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 transition-opacity"
                >
                  Try again
                </button>
              </div>
            )}

            {/* Step 6: Empty State with Drag-and-Drop and Upload Photos Button */}
            {!isLoading && !isError && timelineData.groups.length === 0 && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOverEmpty(true);
                }}
                onDragLeave={() => setIsDraggingOverEmpty(false)}
                onDrop={handleEmptyAreaDrop}
                className={`h-full min-h-[400px] flex flex-col items-center justify-center p-8 text-center text-slate transition-colors ${
                  isDraggingOverEmpty ? "bg-fog/50 border-2 border-dashed border-marigold" : ""
                }`}
              >
                <input
                  type="file"
                  multiple
                  accept="image/*,video/*"
                  ref={fileInputRef}
                  onChange={handleFileInputChange}
                  className="hidden"
                />
                <div className="w-12 h-12 rounded-full bg-fog flex items-center justify-center mb-3">
                  <ImageIcon className="w-6 h-6 text-slate" />
                </div>
                <h3 className="text-sm font-semibold text-ink mb-1">
                  {mediaFilter === "video"
                    ? "No videos yet"
                    : mediaFilter === "favorites"
                      ? "No favorite photos or videos"
                      : "No photos yet"}
                </h3>
                <p className="text-xs text-slate max-w-sm mb-4">
                  {mediaFilter === "video"
                    ? "Videos (MP4, MOV, MKV, or Telegram video notes) will appear here."
                    : mediaFilter === "favorites"
                      ? "Star any photo or video to find it quickly here."
                      : mediaFilter === "photo"
                        ? "Images (JPG, PNG, HEIC, GIF, RAW) will appear here."
                        : "Upload images or videos to build your chronological timeline gallery."}
                </p>
                {mediaFilter !== "favorites" && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-2 px-3.5 py-2 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 transition-opacity"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{mediaFilter === "video" ? "Upload videos" : "Upload photos"}</span>
                  </button>
                )}
              </div>
            )}

            {/* Virtualized Timeline View */}
            {timelineData.groups.length > 0 && (
              <div
                className="relative px-4 sm:px-6 pt-3 pb-24"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const group = timelineData.groups[virtualRow.index];
                  if (!group) return null;

                  return (
                    <div
                      key={group.key}
                      className="absolute left-4 sm:left-6 right-4 sm:right-6"
                      style={{
                        top: `${virtualRow.start}px`,
                        height: `${virtualRow.size}px`,
                      }}
                    >
                      {/* Step 4: Sticky Date Header - Sentence case, NO bottom border, Fog background */}
                      <div className="h-10 sticky top-0 z-10 flex items-center justify-between bg-sheet/95 backdrop-blur px-1 py-1.5 rounded-[2px]">
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleSelectDay(group.items)}
                            className="w-4 h-4 rounded-full border border-slate/40 hover:border-ink flex items-center justify-center transition-all shrink-0"
                            title="Select all in this date"
                          >
                            {group.items.every((it) => selectionStore.isSelected(it.id)) && (
                              <Check className="w-2.5 h-2.5 text-ink stroke-[3]" />
                            )}
                          </button>
                          <h2 className="text-xs font-semibold text-ink">
                            {group.label}
                          </h2>
                          <span className="text-[11px] text-slate tabular-nums">
                            {group.items.length} {group.items.length === 1 ? "item" : "items"}
                          </span>
                        </div>

                        {/* Duplicate hint badge */}
                        {group.duplicateCount > 0 && (
                          <span className="text-[11px] text-slate/90 px-2 py-0.5 rounded bg-fog border border-rule/40 tabular-nums">
                            {group.duplicateCount} similar {group.duplicateCount === 1 ? "photo" : "photos"}
                          </span>
                        )}
                      </div>

                      {/* Group Tile Renderers */}
                      <div className="mt-1 relative">
                        {/* 1. Justified Rows */}
                        {layoutMode === "rows" && (
                          <div className="space-y-[2px]">
                            {group.layout.rows.map((row, rIdx) => (
                              <div
                                key={rIdx}
                                className="flex gap-[2px]"
                                style={{ height: `${row.rowHeight}px` }}
                              >
                                {row.items.map((item) => (
                                  <PhotoTile
                                    key={item.id}
                                    item={item}
                                    width={item.width}
                                    height={row.rowHeight}
                                    density={density}
                                    onOpen={handleOpenPhoto}
                                    tileRef={(el) => {
                                      if (el) tileElementsRef.current.set(item.id, el);
                                      else tileElementsRef.current.delete(item.id);
                                    }}
                                  />
                                ))}
                              </div>
                            ))}
                          </div>
                        )}

                        {/* 2. Waterfall (Masonry) */}
                        {layoutMode === "waterfall" && (
                          <div
                            className="relative w-full"
                            style={{ height: `${group.layout.totalHeight}px` }}
                          >
                            {group.layout.items.map((item) => (
                              <div
                                key={item.id}
                                className="absolute"
                                style={{
                                  left: `${item.x}px`,
                                  top: `${item.y}px`,
                                  width: `${item.width}px`,
                                  height: `${item.height}px`,
                                }}
                              >
                                <PhotoTile
                                  item={item}
                                  width={item.width}
                                  height={item.height}
                                  density={density}
                                  onOpen={handleOpenPhoto}
                                  tileRef={(el) => {
                                    if (el) tileElementsRef.current.set(item.id, el);
                                    else tileElementsRef.current.delete(item.id);
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        {/* 3. Square (1:1 Grid) */}
                        {layoutMode === "square" && (
                          <div
                            className="relative w-full"
                            style={{ height: `${group.layout.totalHeight}px` }}
                          >
                            {group.layout.items.map((item) => (
                              <div
                                key={item.id}
                                className="absolute"
                                style={{
                                  left: `${item.x}px`,
                                  top: `${item.y}px`,
                                  width: `${item.width}px`,
                                  height: `${item.height}px`,
                                }}
                              >
                                <PhotoTile
                                  item={item}
                                  width={item.width}
                                  height={item.height}
                                  density={density}
                                  isSquare
                                  onOpen={handleOpenPhoto}
                                  tileRef={(el) => {
                                    if (el) tileElementsRef.current.set(item.id, el);
                                    else tileElementsRef.current.delete(item.id);
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step 2: Slim, Readable Scrubber Rail (Desktop Only) */}
          <aside
            onMouseEnter={() => setIsHoveringScrubber(true)}
            onMouseLeave={() => {
              setIsHoveringScrubber(false);
              setScrubberTooltip({ visible: false, text: "", top: 0 });
            }}
            className={`w-12 border-l border-rule/50 bg-sheet/80 shrink-0 hidden md:flex flex-col items-center justify-between py-6 text-xs text-slate select-none z-10 transition-opacity duration-300 ${
              isScrubberVisible || isHoveringScrubber
                ? "opacity-100"
                : "opacity-40 hover:opacity-100"
            }`}
          >
            {scrubberItems.map((checkpoint) => (
              <button
                key={checkpoint.groupKey}
                type="button"
                onClick={() => handleScrubberJump(checkpoint.top)}
                onMouseEnter={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setScrubberTooltip({
                    visible: true,
                    text: checkpoint.fullLabel,
                    top: rect.top,
                  });
                }}
                className="w-full px-1 py-1 hover:text-ink text-center text-[11px] text-slate transition-colors hover:font-semibold"
              >
                {checkpoint.label}
              </button>
            ))}
          </aside>
        </div>

        {/* Floating Tooltip during Scrubber Hover */}
        {scrubberTooltip.visible && (
          <div
            className="fixed right-14 z-50 px-2.5 py-1 bg-ink text-sheet text-xs font-medium rounded shadow-lg pointer-events-none transition-all -translate-y-1/2"
            style={{ top: `${scrubberTooltip.top}px` }}
          >
            {scrubberTooltip.text}
          </div>
        )}

        {/* Floating Momentum Date Chip during Scroll (fades 800ms after scroll stops) */}
        {isScrolling && activeScrollDate && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 bg-ink/85 text-sheet text-xs px-3 py-1 rounded-full shadow-md backdrop-blur pointer-events-none animate-in fade-in duration-150">
            {activeScrollDate}
          </div>
        )}

        {/* Desktop Marquee Drag Selection Box */}
        {isMarqueeActive && (
          <div
            className="absolute border border-marigold/70 bg-marigold/10 pointer-events-none z-30"
            style={{
              left: `${Math.min(marquee.startX, marquee.currentX)}px`,
              top: `${Math.min(marquee.startY, marquee.currentY)}px`,
              width: `${Math.abs(marquee.currentX - marquee.startX)}px`,
              height: `${Math.abs(marquee.currentY - marquee.startY)}px`,
            }}
          />
        )}

        {/* Contextual Action Bar when items are selected */}
        <SelectionBar
          selectedCount={selectedCount}
          totalCount={filteredFiles.length}
          onSelectAll={handleSelectAll}
          onClearSelection={() => selectionStore.clear()}
          onDownload={handleDownloadSelected}
          onMove={() => setShowMoveDialog(true)}
          onDelete={handleDeleteSelected}
          extraActions={[
            {
              label: "Favorite",
              icon: <Star className="w-3.5 h-3.5 fill-marigold text-marigold" />,
              onClick: handleFavoriteSelected,
            },
          ]}
        />

        {/* Move Dialog */}
        {showMoveDialog && (
          <MoveDialog
            isOpen={showMoveDialog}
            onClose={() => setShowMoveDialog(false)}
            itemIds={selectionStore.getSelectedIds()}
            onMoved={() => {
              selectionStore.clear();
              queryClient.invalidateQueries({ queryKey: ["photos"] });
            }}
          />
        )}

        {/* Preview Lightbox */}
        <Suspense fallback={null}>
          <PreviewOverlay items={timelineData.allItems} />
        </Suspense>

        {/* Undo Toast */}
        {undoToast && (
          <UndoToast
            message={undoToast.message}
            onUndo={undoToast.onUndo}
            onClose={() => setUndoToast(null)}
          />
        )}
      </div>
    </AppShell>
  );
}

/**
 * Reusable Photo Tile Component (Step 4)
 * - 2px radius everywhere
 * - Dominant color & BlurHash placeholder
 * - Flat top functional scrim on hover (desktop)
 * - Video duration badge (bottom-left, semi-transparent Ink background, white monospace text, 2px radius)
 * - Selected state scales down to ~95% with tick and marigold ring
 */
function PhotoTile({
  item,
  width,
  height,
  density,
  isSquare = false,
  onOpen,
  tileRef,
}) {
  const isSelected = useIsItemSelected(item.id);
  const subtype = (item.subtype || "").toLowerCase();
  const isVideo = item.category === "video" || (!item.category && item.mime_type?.startsWith("video/"));
  const isGif = !isVideo && (subtype === "gif" || item.mime_type?.toLowerCase() === "image/gif");
  const isRaw = !isVideo && subtype === "raw";
  const isFav = Boolean(item.is_favorite) || favoritesStore.isFavorite(item.id);

  const handleClick = (e) => {
    if (e.target.closest("button")) return;

    if (e.shiftKey) {
      selectionStore.selectRange(item.id);
    } else if (e.ctrlKey || e.metaKey) {
      selectionStore.toggle(item.id);
    } else {
      onOpen(item);
    }
  };

  const handleCheckboxClick = (e) => {
    e.stopPropagation();
    selectionStore.toggle(item.id);
  };

  const handleStarClick = (e) => {
    e.stopPropagation();
    favoritesStore.toggle(item);
    queryClient.invalidateQueries({ queryKey: ["photos"] });
  };

  return (
    <m.div
      layout="position"
      transition={motionSpring}
      ref={tileRef}
      data-photo-tile
      onClick={handleClick}
      className={`relative group rounded-[2px] overflow-hidden cursor-pointer select-none transition-transform duration-[140ms] ${
        isSelected ? "scale-[0.94] ring-2 ring-marigold z-10" : "hover:brightness-[0.98]"
      }`}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        backgroundColor: item.dominant_color || "var(--tv-fog)",
      }}
    >
      {/* OptimizedImage with full file={item} */}
      <OptimizedImage
        file={item}
        size={density === "month" ? "sm" : "md"}
        className="w-full h-full object-cover rounded-[2px]"
      />

      {/* Desktop Top Scrim (h-9, dark gradient, hover only unless selected, 100ms fade) */}
      <div
        className={`absolute top-0 inset-x-0 h-9 bg-gradient-to-b from-black/50 to-transparent flex items-center justify-between px-2 transition-opacity duration-[100ms] ${
          isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        }`}
      >
        {/* Circular Checkbox at Top-Left */}
        <button
          type="button"
          onClick={handleCheckboxClick}
          aria-label="Select photo"
          className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-all duration-[80ms] ease-out ${
            isSelected
              ? "bg-marigold border-marigold text-ink scale-100"
              : "border-white/70 hover:border-white bg-black/20 scale-90 group-hover:scale-100"
          }`}
        >
          {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
        </button>

        {/* Favorite Star at Top-Right */}
        <button
          type="button"
          onClick={handleStarClick}
          aria-label="Favorite photo"
          className="p-1 text-white/80 hover:text-marigold transition-colors duration-[100ms]"
        >
          <Star className={`w-3.5 h-3.5 ${isFav ? "fill-marigold text-marigold" : ""}`} />
        </button>
      </div>

      {/* Video Duration / Format Badge */}
      {isVideo && (
        <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 bg-ink/75 text-sheet text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded-[2px] backdrop-blur-sm pointer-events-none">
          <Play className="w-2.5 h-2.5 fill-current text-sheet" />
          <span>{formatDuration(item.duration_seconds) || (subtype === "video_note" ? "Note" : "Video")}</span>
        </div>
      )}
      {isGif && (
        <div className="absolute bottom-1.5 left-1.5 bg-ink/75 text-sheet text-[10px] font-mono font-semibold tracking-wide px-1.5 py-0.5 rounded-[2px] backdrop-blur-sm pointer-events-none">
          GIF
        </div>
      )}
      {isRaw && (
        <div className="absolute bottom-1.5 left-1.5 bg-ink/75 text-sheet text-[10px] font-mono font-semibold tracking-wide px-1.5 py-0.5 rounded-[2px] backdrop-blur-sm pointer-events-none">
          RAW
        </div>
      )}
    </m.div>
  );
}

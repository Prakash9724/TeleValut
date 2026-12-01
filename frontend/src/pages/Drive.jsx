import React, { useCallback, useEffect, useMemo, useRef, useState, Suspense, lazy } from "react";
import { useParams, useNavigate, Link, useSearchParams } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useQuery } from "@tanstack/react-query";
import {
  Folder as FolderIcon,
  FileText,
  Download,
  Trash2,
  Edit3,
  FolderInput,
  Upload,
  LayoutList,
  LayoutGrid,
  Rows,
  ChevronRight,
  MoreVertical,
  Plus,
  Info,
  ArrowUp,
  ArrowDown,
  CheckSquare,
  Square,
  AlertCircle,
  RefreshCw,
  X,
  DownloadCloud,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { ContextMenu } from "../components/context-menu";
import { DetailsPanel } from "../components/details-panel";
import { MoveDialog } from "../components/move-dialog";
import { perf } from "../lib/perf";
import { UndoToast } from "../components/undo-toast";
import { UploadTray } from "../components/upload-tray";
import { DuplicateDialog } from "../components/duplicate-dialog";
import { ShareDialog } from "../components/share-dialog";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { driveApi, getDownloadUrl } from "../lib/api";
import { uploadManager } from "../lib/upload-manager";
import { eventSourceStore } from "../lib/event-source";
import { favoritesStore } from "../lib/features";
import { queryClient } from "../lib/query-client";
import { selectionStore, useSelectedCount, useSelectedIds } from "../lib/selection-store";
import { SelectionBar } from "../components/selection-bar";
import { ItemRow } from "../components/item-row";
import { ItemGridTile } from "../components/item-grid-tile";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ImportWizard } from "../components/import-wizard";
import { m, AnimatePresence, motionSpring, motionEasings, getFolderTravelTransition } from "../lib/motion";

const PreviewOverlay = lazy(() =>
  import("../features/preview/PreviewOverlay").then((m) => ({ default: m.PreviewOverlay }))
);

function SkeletonRows({ isCompact = false }) {
  const rowHeight = isCompact ? "h-8" : "h-10";
  return (
    <div className="divide-y divide-rule animate-pulse select-none" role="status" aria-label="Loading directory">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className={`grid grid-cols-12 px-4 sm:px-6 items-center ${rowHeight}`}>
          <div className="col-span-7 flex items-center gap-3">
            <div className="w-4 h-4 rounded-full bg-rule/50 shrink-0" />
            <div className="w-4 h-4 rounded bg-rule/50 shrink-0" />
            <div
              className="h-3.5 bg-rule/50 rounded"
              style={{ width: `${Math.floor(25 + ((i * 37) % 50))}%` }}
            />
          </div>
          <div className="col-span-3">
            <div className="h-3 w-16 bg-rule/40 rounded" />
          </div>
          <div className="col-span-2 flex justify-end">
            <div className="h-3 w-12 bg-rule/40 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Drive() {
  const navigate = useNavigate();
  const params = useParams();
  const currentFolderId = params.folderId || null;

  const [searchParams] = useSearchParams();

  // Fine-grained selection from store
  const selectedIds = useSelectedIds();
  const selectedCount = useSelectedCount();

  const [viewMode, setViewMode] = useState("list");
  const [sortField, setSortField] = useState("name");
  const [sortDirection, setSortDirection] = useState("asc");

  // Inline Rename (F2)
  const [renamingItemId, setRenamingItemId] = useState(null);
  const [renameValue, setRenameValue] = useState("");

  // Inline New Folder row
  const [showInlineNewFolder, setShowInlineNewFolder] = useState(false);
  const [inlineNewFolderName, setInlineNewFolderName] = useState("");

  // Context Menu
  const [contextMenuPos, setContextMenuPos] = useState(null);
  const [contextMenuItem, setContextMenuItem] = useState(null);

  // Details Panel
  const [showDetails, setShowDetails] = useState(false);
  const [detailItem, setDetailItem] = useState(null);

  // Move Dialog
  const [isMoveDialogOpen, setIsMoveDialogOpen] = useState(false);
  const [shareItem, setShareItem] = useState(null);

  // Drag and Drop
  const [isDraggingOverPage, setIsDraggingOverPage] = useState(false);
  const [dragOverItemId, setDragOverItemId] = useState(null);
  const [dragOverBreadcrumbId, setDragOverBreadcrumbId] = useState(null);

  // Upload state
  const [uploads, setUploads] = useState([]);
  const [showUploadTray, setShowUploadTray] = useState(false);

  // Duplicate prompt
  const [duplicatePrompt, setDuplicatePrompt] = useState({
    isOpen: false,
    fileName: "",
    existingFile: null,
    resolve: null,
  });

  // Undo Toast
  const [undoAction, setUndoAction] = useState(null);

  // Import wizard and delete confirmation state
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [deleteConfirmState, setDeleteConfirmState] = useState({
    isOpen: false,
    items: [],
    deleteFromTelegram: false,
  });

  // Hidden file inputs
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const parentRef = useRef(null);

  useEffect(() => {
    const saved = localStorage.getItem("tv_view_mode");
    if (saved) setViewMode(saved);
  }, []);

  const [containerWidth, setContainerWidth] = useState(1024);

  useEffect(() => {
    const el = parentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(Math.max(300, Math.floor(entry.contentRect.width)));
      }
    });
    ro.observe(el);
    setContainerWidth(Math.max(300, Math.floor(el.clientWidth || 1024)));
    return () => ro.disconnect();
  }, []);

  const changeViewMode = (mode) => {
    React.startTransition(() => {
      setViewMode(mode);
    });
    localStorage.setItem("tv_view_mode", mode);
  };

  // Load Folder & File Contents via TanStack Query (30s staleTime, keepPreviousData)
  const fetchFolderData = useCallback(async () => {
    perf.mark("folder-open-start");
    let res;
    if (currentFolderId) {
      res = await driveApi.getFolderContents(currentFolderId);
    } else {
      const [subfolders, fileRes] = await Promise.all([
        driveApi.getFolders(null),
        driveApi.getFiles("root"),
      ]);
      res = {
        folder: null,
        breadcrumbs: [{ id: null, name: "Home" }],
        subfolders: subfolders || [],
        files: fileRes.files || [],
      };
    }
    requestAnimationFrame(() => {
      perf.measure("folder-open", "folder-open-start");
    });
    return res;
  }, [currentFolderId]);

  const {
    data: folderData = {
      folder: null,
      breadcrumbs: [{ id: null, name: "Home" }],
      subfolders: [],
      files: [],
    },
    isLoading,
    error: queryError,
    refetch: loadContents,
  } = useQuery({
    queryKey: ["folder", currentFolderId || "root"],
    queryFn: fetchFolderData,
    staleTime: 30 * 1000,
    placeholderData: (previousData) => previousData,
  });

  const errorMessage = queryError ? queryError.message || "Failed to load directory." : null;

  // Optimistic insertion & live updates on upload.done and storage.changed
  useEffect(() => {
    const handleUploaded = (e) => {
      const file = e.detail?.file;
      if (file && (file.folder_id === currentFolderId || (!file.folder_id && !currentFolderId))) {
        queryClient.setQueryData(["folder", currentFolderId || "root"], (old) => {
          if (!old) return old;
          const files = old.files || [];
          if (files.some((f) => f.id === file.id)) return old;
          return {
            ...old,
            files: [file, ...files],
          };
        });
      }
      loadContents();
    };

    window.addEventListener("tv:file-uploaded", handleUploaded);
    const unsubStorage = eventSourceStore.subscribe("storage.changed", () => {
      loadContents();
    });

    return () => {
      window.removeEventListener("tv:file-uploaded", handleUploaded);
      unsubStorage();
    };
  }, [currentFolderId, loadContents]);

  // Prefetch folder listing when pointer hovers for ~120 ms or on focus
  const prefetchFolder = useCallback((folderId) => {
    if (!folderId) return;
    queryClient.prefetchQuery({
      queryKey: ["folder", folderId],
      queryFn: () => driveApi.getFolderContents(folderId),
      staleTime: 30 * 1000,
    });
  }, []);

  // Open item handler (OneDrive style or double-click preference)
  const handleOpenItem = useCallback(
    (item) => {
      if (item.isFolder) {
        navigate(`/drive/${item.id}`);
      } else {
        const folderPart = currentFolderId ? `/${currentFolderId}` : "";
        navigate(`/drive${folderPart}?preview=${item.id}`);
      }
    },
    [currentFolderId, navigate]
  );

  const handleToggleFavorite = useCallback((item) => {
    favoritesStore.toggle(item);
    queryClient.invalidateQueries({ queryKey: ["folder"] });
  }, []);

  useEffect(() => {
    selectionStore.clear();
    setRenamingItemId(null);
    setShowInlineNewFolder(false);
  }, [currentFolderId]);

  // Subscribe to UploadManager
  useEffect(() => {
    uploadManager.setDuplicateHandler((fileName, existingFile) => {
      return new Promise((resolve) => {
        setDuplicatePrompt({
          isOpen: true,
          fileName,
          existingFile,
          resolve,
        });
      });
    });

    const unsub = uploadManager.subscribe((items) => {
      setUploads(items);
      const anyDone = items.some((i) => i.status === "done");
      if (anyDone) {
        loadContents();
      }
    });
    return unsub;
  }, [loadContents]);

  // Clipboard paste listener
  useEffect(() => {
    const handlePaste = (e) => {
      if (e.clipboardData && e.clipboardData.files && e.clipboardData.files.length > 0) {
        uploadManager.addFiles(Array.from(e.clipboardData.files), currentFolderId);
        setShowUploadTray(true);
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [currentFolderId]);

  // Travel direction tracking (+1 = forward/deeper, -1 = back/higher)
  const prevBreadcrumbLenRef = useRef(1);
  const [travelDirection, setTravelDirection] = useState(1);
  const animatedFoldersRef = useRef(new Set());

  useEffect(() => {
    const curLen = folderData?.breadcrumbs?.length || 1;
    const prevLen = prevBreadcrumbLenRef.current;
    if (curLen !== prevLen) {
      setTravelDirection(curLen >= prevLen ? 1 : -1);
      prevBreadcrumbLenRef.current = curLen;
    }
  }, [folderData?.breadcrumbs]);

  const folderKey = currentFolderId || "root";
  const shouldStagger = !animatedFoldersRef.current.has(folderKey);
  useEffect(() => {
    if (!animatedFoldersRef.current.has(folderKey) && folderData?.subfolders && folderData?.files) {
      animatedFoldersRef.current.add(folderKey);
    }
  }, [folderKey, folderData?.subfolders, folderData?.files]);

  // Combine items & sorting (Folders always on top)
  const combinedItems = useMemo(() => {
    const folderItems = folderData.subfolders.map((f) => ({
      id: f.id,
      name: f.name,
      isFolder: true,
      created_at: f.created_at,
      raw: f,
    }));

    const fileItems = folderData.files.map((file) => ({
      ...file,
      id: file.id,
      name: file.name,
      isFolder: false,
      size: file.size,
      mime_type: file.mime_type,
      sha256: file.sha256,
      created_at: file.created_at,
      folder_id: file.folder_id,
      width: file.width,
      height: file.height,
      dominant_color: file.dominant_color,
      blurhash: file.blurhash,
      duration_seconds: file.duration_seconds,
      taken_at: file.taken_at,
      has_thumbnail: file.has_thumbnail,
      raw: file,
    }));

    return [...folderItems, ...fileItems].sort((a, b) => {
      if (a.isFolder && !b.isFolder) return -1;
      if (!a.isFolder && b.isFolder) return 1;

      let comparison = 0;
      if (sortField === "name") {
        comparison = a.name.localeCompare(b.name);
      } else if (sortField === "modified") {
        comparison = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      } else if (sortField === "size") {
        comparison = (a.size || 0) - (b.size || 0);
      } else if (sortField === "type") {
        const typeA = a.isFolder ? "folder" : a.mime_type || "";
        const typeB = b.isFolder ? "folder" : b.mime_type || "";
        comparison = typeA.localeCompare(typeB);
      }
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [folderData, sortField, sortDirection]);

  // Virtualizer for smooth 120fps scrolling in list mode
  const rowVirtualizer = useVirtualizer({
    count: combinedItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => (viewMode === "compact" ? 32 : 40),
    overscan: 8,
  });

  // Multi-column grid virtualization for 60fps scrolling across 10,000+ items
  const gridColumns = useMemo(() => {
    if (containerWidth >= 1280) return 6;
    if (containerWidth >= 1024) return 5;
    if (containerWidth >= 768) return 4;
    if (containerWidth >= 640) return 3;
    return 2;
  }, [containerWidth]);

  const gridRows = useMemo(() => {
    const rows = [];
    for (let i = 0; i < combinedItems.length; i += gridColumns) {
      rows.push(combinedItems.slice(i, i + gridColumns));
    }
    return rows;
  }, [combinedItems, gridColumns]);

  const gridRowVirtualizer = useVirtualizer({
    count: gridRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 180,
    overscan: 6,
  });

  // Keyboard navigation & Shortcuts (F2 rename, Delete trash)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.key === "F2") {
        e.preventDefault();
        const selected = selectionStore.getSelectedIds();
        if (selected.length === 1) {
          const item = combinedItems.find((i) => i.id === selected[0]);
          if (item) {
            setRenamingItemId(item.id);
            setRenameValue(item.name);
          }
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectionStore.getCount() > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === "a") {
        e.preventDefault();
        selectionStore.selectAll(combinedItems);
      } else if (e.key === "Escape") {
        selectionStore.clear();
        setRenamingItemId(null);
        setShowInlineNewFolder(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [combinedItems]);

  // Selection handlers
  const handleItemClick = (e, item) => {
    if (renamingItemId === item.id) return;

    if (e.shiftKey) {
      selectionStore.selectRange(item.id, combinedItems);
    } else if (e.ctrlKey || e.metaKey) {
      selectionStore.toggle(item.id);
    } else {
      selectionStore.selectOnly(item.id);
    }
  };

  const handleSelectAll = () => {
    if (selectionStore.getCount() === combinedItems.length && combinedItems.length > 0) {
      selectionStore.clear();
    } else {
      selectionStore.selectAll(combinedItems);
    }
  };

  // Inline New Folder submit
  const handleInlineNewFolderSubmit = async (e) => {
    e.preventDefault();
    const name = inlineNewFolderName.trim();
    if (!name) return;

    try {
      const created = await driveApi.createFolder(name, currentFolderId);
      queryClient.setQueryData(["folder", currentFolderId || "root"], (old) => {
        if (!old) {
          return {
            folder: null,
            breadcrumbs: [{ id: null, name: "Home" }],
            subfolders: [created],
            files: [],
          };
        }
        const existing = old.subfolders || [];
        if (existing.some((f) => f.id === created.id)) return old;
        return {
          ...old,
          subfolders: [created, ...existing],
        };
      });
      setShowInlineNewFolder(false);
      setInlineNewFolderName("");
      queryClient.invalidateQueries({ queryKey: ["folder"] });
      window.dispatchEvent(new CustomEvent("tv:folders-changed"));
    } catch (err) {
      alert(err?.message || "Failed to create folder");
    }
  };

  // Inline Rename submit
  const handleInlineRenameSubmit = async (item) => {
    if (!renameValue.trim() || renameValue === item.name) {
      setRenamingItemId(null);
      return;
    }

    const newName = renameValue.trim();
    setRenamingItemId(null);

    // Optimistic update via TanStack Query cache
    queryClient.setQueryData(["folder", currentFolderId || "root"], (old) => {
      if (!old) return old;
      if (item.isFolder) {
        return {
          ...old,
          subfolders: (old.subfolders || []).map((f) =>
            f.id === item.id ? { ...f, name: newName } : f
          ),
        };
      }
      return {
        ...old,
        files: (old.files || []).map((file) =>
          file.id === item.id ? { ...file, name: newName } : file
        ),
      };
    });

    try {
      if (item.isFolder) {
        await driveApi.updateFolder(item.id, { name: newName });
        window.dispatchEvent(new CustomEvent("tv:folders-changed"));
      } else {
        await driveApi.updateFile(item.id, { name: newName });
      }
      queryClient.invalidateQueries({ queryKey: ["folder"] });
    } catch {
      loadContents();
    }
  };

  // Delete / Trash
  const executeDelete = async (itemsToDelete, deleteFromTelegram = false) => {
    const count = itemsToDelete.length;
    setUndoAction({
      id: Math.random().toString(),
      message: `${count} ${count === 1 ? "item" : "items"} moved to trash`,
      onUndo: async () => {
        await Promise.all(
          itemsToDelete.map((i) =>
            i.isFolder ? driveApi.restoreFolder(i.id) : driveApi.restoreFile(i.id)
          )
        );
        queryClient.invalidateQueries({ queryKey: ["folder"] });
      },
    });

    try {
      await Promise.all(
        itemsToDelete.map((i) =>
          i.isFolder ? driveApi.deleteFolder(i.id) : driveApi.deleteFile(i.id, deleteFromTelegram)
        )
      );
    } finally {
      queryClient.invalidateQueries({ queryKey: ["folder"] });
      if (itemsToDelete.some((i) => i.isFolder)) {
        window.dispatchEvent(new CustomEvent("tv:folders-changed"));
      }
    }
  };

  const handleDeleteSelected = async () => {
    const ids = selectionStore.getSelectedIds();
    const count = ids.length;
    if (count === 0) return;

    const itemsToDelete = combinedItems.filter((i) => ids.includes(i.id));
    selectionStore.clear();

    const hasImported = itemsToDelete.some((i) => i.source === "imported");
    if (hasImported) {
      setDeleteConfirmState({
        isOpen: true,
        items: itemsToDelete,
        deleteFromTelegram: false,
      });
      return;
    }

    await executeDelete(itemsToDelete, false);
  };

  // Move items
  const handleMoveItems = async (targetFolderId) => {
    const ids = selectionStore.getSelectedIds();
    const itemsToMove = combinedItems.filter((i) => ids.includes(i.id));
    if (itemsToMove.length === 0) return;

    selectionStore.clear();

    try {
      await Promise.all(
        itemsToMove.map((i) =>
          i.isFolder
            ? driveApi.updateFolder(i.id, { parent_id: targetFolderId })
            : driveApi.updateFile(i.id, { folder_id: targetFolderId })
        )
      );
    } finally {
      queryClient.invalidateQueries({ queryKey: ["folder"] });
      if (itemsToDelete.some((i) => i.isFolder)) {
        window.dispatchEvent(new CustomEvent("tv:folders-changed"));
      }
    }

    setUndoAction({
      id: Math.random().toString(),
      message: `Moved ${itemsToMove.length} ${itemsToMove.length === 1 ? "item" : "items"}`,
      onUndo: async () => {
        await Promise.all(
          itemsToMove.map((i) =>
            i.isFolder
              ? driveApi.updateFolder(i.id, { parent_id: currentFolderId })
              : driveApi.updateFile(i.id, { folder_id: currentFolderId })
          )
        );
        queryClient.invalidateQueries({ queryKey: ["folder"] });
      },
    });
  };

  // Download selected files
  const handleDownloadSelected = () => {
    const ids = selectionStore.getSelectedIds();
    const filesToDownload = combinedItems.filter((i) => ids.includes(i.id) && !i.isFolder);
    filesToDownload.forEach((file) => {
      const link = document.createElement("a");
      link.href = getDownloadUrl(file.id);
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    });
  };

  // Upload handler
  const handleFilesUpload = (fileList) => {
    if (!fileList || fileList.length === 0) return;
    uploadManager.addFiles(Array.from(fileList), currentFolderId);
    setShowUploadTray(true);
  };

  const handleFolderUpload = (fileList) => {
    if (!fileList || fileList.length === 0) return;
    uploadManager.addFolder(Array.from(fileList));
    setShowUploadTray(true);
  };

  const handleContextMenu = (e, item) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuPos({ x: e.clientX, y: e.clientY });
    setContextMenuItem(item);
    if (!selectionStore.isSelected(item.id)) {
      selectionStore.selectOnly(item.id);
    }
  };

  const formatSize = (bytes) => {
    if (!bytes || bytes === 0) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const selectedItems = useMemo(
    () => combinedItems.filter((i) => selectedIds.includes(i.id)),
    [combinedItems, selectedIds]
  );

  return (
    <AppShell
      currentFolderId={currentFolderId}
      onNewFolderClick={() => setShowInlineNewFolder(true)}
      onUploadFilesClick={() => fileInputRef.current?.click()}
      onUploadFolderClick={() => folderInputRef.current?.click()}
      activeUploadsCount={
        uploads.filter(
          (u) =>
            u.status === "uploading_server" ||
            u.status === "saving_telegram" ||
            u.status === "queued" ||
            u.status === "flood_wait"
        ).length
      }
      onToggleUploadTray={() => setShowUploadTray(!showUploadTray)}
      onDropOnFolder={(targetId, droppedItem) => {
        if (droppedItem?.id) {
          selectionStore.selectOnly(droppedItem.id);
          handleMoveItems(targetId);
        }
      }}
    >
      <div
        className="flex-1 flex flex-col bg-sheet overflow-hidden relative"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOverPage(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            setIsDraggingOverPage(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingOverPage(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleFilesUpload(e.dataTransfer.files);
          }
        }}
      >
        {/* Full-Page Drop Overlay */}
        {isDraggingOverPage && (
          <div className="absolute inset-0 z-50 bg-fog/90 border-2 border-dashed border-marigold flex flex-col items-center justify-center pointer-events-none text-ink animate-in fade-in duration-100">
            <Upload className="w-10 h-10 text-marigold mb-2 animate-bounce" />
            <p className="text-sm font-semibold">Drop files to upload to Telegram vault</p>
            <p className="text-xs text-slate mt-0.5">Files uploaded as document in original quality</p>
          </div>
        )}

        {/* Toolbar & Contextual Action Bar */}
        <div className="h-11 border-b border-rule px-4 sm:px-6 flex items-center justify-between gap-4 bg-sheet shrink-0">
          {selectedCount > 0 ? (
            <div className="flex items-center justify-between w-full text-xs">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => selectionStore.clear()}
                  className="p-1 text-slate hover:text-ink rounded"
                  title="Clear selection"
                >
                  <X className="w-4 h-4" />
                </button>
                <span className="font-semibold text-ink tabular-nums">
                  {selectedCount} selected
                </span>
              </div>

              <div className="flex items-center gap-2">
                {selectedCount === 1 && !selectedItems[0]?.isFolder && (
                  <a
                    href={getDownloadUrl(selectedItems[0]?.id)}
                    download
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => setIsMoveDialogOpen(true)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
                >
                  <FolderInput className="w-3.5 h-3.5" />
                  <span>Move</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDetailItem(selectedItems[0]);
                    setShowDetails(true);
                  }}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
                >
                  <Info className="w-3.5 h-3.5" />
                  <span>Details</span>
                </button>

                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded hover:bg-fault/10 text-fault transition-colors font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Interactive Breadcrumb with Drop Targets */}
              <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs overflow-x-auto py-1">
                {folderData.breadcrumbs.map((b, idx) => {
                  const isLast = idx === folderData.breadcrumbs.length - 1;
                  const href = b.id ? `/drive/${b.id}` : "/drive";

                  return (
                    <m.div
                      key={b.id || "root"}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.14, ease: motionEasings.enter }}
                      className="flex items-center gap-1 shrink-0"
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverBreadcrumbId(b.id || "root");
                      }}
                      onDragLeave={() => setDragOverBreadcrumbId(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverBreadcrumbId(null);
                        try {
                          const data = JSON.parse(e.dataTransfer.getData("application/json"));
                          if (data && data.id) {
                            selectionStore.selectOnly(data.id);
                            handleMoveItems(b.id);
                          }
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate/40" />}
                      <Link
                        to={href}
                        className={`px-1.5 py-0.5 rounded transition-colors ${
                          isLast
                            ? "font-semibold text-ink"
                            : "text-slate hover:text-ink hover:bg-fog"
                        } ${dragOverBreadcrumbId === (b.id || "root") ? "bg-marigold/20 text-marigold" : ""}`}
                      >
                        {b.name}
                      </Link>
                    </m.div>
                  );
                })}
              </nav>

              {/* View Switches & Details Toggle */}
              <div className="flex items-center gap-2 shrink-0">
                <div className="flex items-center border border-rule rounded-input p-0.5 bg-fog relative">
                  <button
                    type="button"
                    onClick={() => changeViewMode("list")}
                    className={`relative p-1 rounded transition-colors ${
                      viewMode === "list" ? "text-ink font-medium" : "text-slate hover:text-ink"
                    }`}
                    title="Dense list view"
                  >
                    {viewMode === "list" && (
                      <m.div
                        layoutId="drive-view-pill"
                        className="absolute inset-0 bg-sheet rounded shadow-xs"
                        transition={motionSpring}
                      />
                    )}
                    <LayoutList className="w-3.5 h-3.5 relative z-10" />
                  </button>
                  <button
                    type="button"
                    onClick={() => changeViewMode("grid")}
                    className={`relative p-1 rounded transition-colors ${
                      viewMode === "grid" ? "text-ink font-medium" : "text-slate hover:text-ink"
                    }`}
                    title="Grid view"
                  >
                    {viewMode === "grid" && (
                      <m.div
                        layoutId="drive-view-pill"
                        className="absolute inset-0 bg-sheet rounded shadow-xs"
                        transition={motionSpring}
                      />
                    )}
                    <LayoutGrid className="w-3.5 h-3.5 relative z-10" />
                  </button>
                  <button
                    type="button"
                    onClick={() => changeViewMode("compact")}
                    className={`relative p-1 rounded transition-colors ${
                      viewMode === "compact" ? "text-ink font-medium" : "text-slate hover:text-ink"
                    }`}
                    title="Compact list view"
                  >
                    {viewMode === "compact" && (
                      <m.div
                        layoutId="drive-view-pill"
                        className="absolute inset-0 bg-sheet rounded shadow-xs"
                        transition={motionSpring}
                      />
                    )}
                    <Rows className="w-3.5 h-3.5 relative z-10" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowDetails(!showDetails)}
                  className={`p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors ${
                    showDetails ? "bg-fog text-ink" : ""
                  }`}
                  title="Toggle details panel"
                >
                  <Info className="w-4 h-4" />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Content Workspace */}
        <div className="flex-1 flex overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <m.div
              key={currentFolderId || "root"}
              {...getFolderTravelTransition(travelDirection)}
              className="flex-1 flex flex-col overflow-hidden"
            >
              <div ref={parentRef} className="flex-1 overflow-y-auto flex flex-col scroll-momentum">
            {/* Table Header */}
            {viewMode !== "grid" && (
              <div className="grid grid-cols-12 px-4 sm:px-6 py-2 border-b border-rule text-xs font-medium text-slate select-none bg-fog/30 sticky top-0 z-10">
                <div className="col-span-6 sm:col-span-7 flex items-center gap-3">
                  <button type="button" onClick={handleSelectAll} className="p-0.5 text-slate hover:text-ink">
                    {selectedCount === combinedItems.length && combinedItems.length > 0 ? (
                      <CheckSquare className="w-3.5 h-3.5 text-ink" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (sortField === "name") setSortDirection(sortDirection === "asc" ? "desc" : "asc");
                      else { setSortField("name"); setSortDirection("asc"); }
                    }}
                    className="flex items-center gap-1 hover:text-ink"
                  >
                    <span>Name</span>
                    {sortField === "name" && (sortDirection === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
                  </button>
                </div>

                <div className="col-span-3 sm:col-span-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (sortField === "modified") setSortDirection(sortDirection === "asc" ? "desc" : "asc");
                      else { setSortField("modified"); setSortDirection("desc"); }
                    }}
                    className="flex items-center gap-1 hover:text-ink"
                  >
                    <span>Modified</span>
                    {sortField === "modified" && (sortDirection === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
                  </button>
                </div>

                <div className="col-span-3 sm:col-span-2 text-right">
                  <button
                    type="button"
                    onClick={() => {
                      if (sortField === "size") setSortDirection(sortDirection === "asc" ? "desc" : "asc");
                      else { setSortField("size"); setSortDirection("desc"); }
                    }}
                    className="inline-flex items-center gap-1 hover:text-ink"
                  >
                    <span>Size</span>
                    {sortField === "size" && (sortDirection === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
                  </button>
                </div>
              </div>
            )}

            {/* Inline New Folder Row at top */}
            <AnimatePresence>
              {showInlineNewFolder && (
                <m.form
                  key="inline-new-folder"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: motionEasings.standard }}
                  onSubmit={handleInlineNewFolderSubmit}
                  className="overflow-hidden grid grid-cols-12 px-4 sm:px-6 h-10 items-center bg-fog/60 border-b border-rule text-xs"
                >
                  <div className="col-span-12 flex items-center gap-2">
                    <FolderIcon className="w-4 h-4 text-slate shrink-0" />
                    <input
                      type="text"
                      autoFocus
                      placeholder="New folder name"
                      value={inlineNewFolderName}
                      onChange={(e) => setInlineNewFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setShowInlineNewFolder(false);
                      }}
                      className="h-7 px-2 bg-sheet border border-ink rounded-input text-xs text-ink focus:outline-none max-w-xs"
                    />
                    <button type="submit" className="h-7 px-2.5 bg-ink text-sheet rounded-btn text-xs font-medium btn-press">
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowInlineNewFolder(false)}
                      className="h-7 px-2 text-slate hover:text-ink text-xs btn-press"
                    >
                      Cancel
                    </button>
                  </div>
                </m.form>
              )}
            </AnimatePresence>

            {/* Selection Bar for Selection Mode */}
            <SelectionBar
              allItems={combinedItems}
              onDownload={handleDownloadSelected}
              onMove={() => setIsMoveDialogOpen(true)}
              onDelete={handleDeleteSelected}
            />

            {/* Loading Skeleton when first loading unvisited folder */}
            {isLoading && combinedItems.length === 0 ? (
              <SkeletonRows isCompact={viewMode === "compact"} />
            ) : errorMessage ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-fault space-y-3">
                <AlertCircle className="w-8 h-8" />
                <p className="font-medium">{errorMessage}</p>
                <button
                  type="button"
                  onClick={loadContents}
                  className="px-3 py-1.5 bg-ink text-sheet rounded-btn flex items-center gap-1.5 font-medium hover:opacity-90"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : combinedItems.length === 0 && !showInlineNewFolder ? (
              <div className="flex-1 flex flex-col items-center justify-center p-12 text-center text-slate text-xs space-y-3 select-none">
                <div className="w-12 h-12 rounded-full bg-fog flex items-center justify-center text-slate/50">
                  <FolderIcon className="w-6 h-6 stroke-1" />
                </div>
                <div>
                  <p className="font-semibold text-ink text-sm">This folder is empty</p>
                  <p className="mt-0.5">Drag files anywhere here to upload to your Telegram vault</p>
                </div>
                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowInlineNewFolder(true)}
                    className="px-3 py-1.5 rounded-btn border border-rule hover:bg-fog text-ink font-medium"
                  >
                    New folder
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-btn bg-ink text-sheet font-medium hover:opacity-90"
                  >
                    Upload files
                  </button>
                </div>

                {/* Import Channel Callout */}
                <div className="mt-6 max-w-sm w-full p-4 rounded-xl border border-rule bg-fog/40 text-left flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-fog border border-rule flex items-center justify-center text-ink shrink-0 mt-0.5">
                    <DownloadCloud className="w-4 h-4" />
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold text-ink text-xs">
                      Your Telegram channel already has files?
                    </p>
                    <p className="text-[11px] text-slate mt-0.5 leading-relaxed">
                      Index existing photos, videos, and documents directly into TeleVault without re-uploading.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowImportWizard(true)}
                      className="mt-3 px-3 py-1.5 rounded-lg bg-ink text-sheet font-medium text-[11px] hover:opacity-90 transition-opacity inline-flex items-center gap-1.5 shadow-sm"
                    >
                      <span>Import channel content</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ) : viewMode === "list" || viewMode === "compact" ? (
              /* Virtualized List View with Tuned Overscan */
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const item = combinedItems[virtualRow.index];
                  const isRenaming = renamingItemId === item.id;
                  const isDragTarget = dragOverItemId === item.id;
                  const rowHeightClass = viewMode === "compact" ? "h-8" : "h-10";

                  return (
                    <ItemRow
                      key={item.id}
                      item={item}
                      index={virtualRow.index}
                      allItems={combinedItems}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      isDragTarget={isDragTarget}
                      isRenaming={isRenaming}
                      renameValue={renameValue}
                      onRenameChange={setRenameValue}
                      onRenameSubmit={handleInlineRenameSubmit}
                      onRenameCancel={() => setRenamingItemId(null)}
                      onOpen={handleOpenItem}
                      onContextMenu={handleContextMenu}
                      onPrefetch={prefetchFolder}
                      isFavorite={favoritesStore.isFavorite(item.id)}
                      onToggleFavorite={handleToggleFavorite}
                      rowHeightClass={rowHeightClass}
                      shouldStagger={shouldStagger}
                    />
                  );
                })}
              </div>
            ) : (
              /* Virtualized Multi-Column Grid View */
              <div
                style={{
                  height: `${gridRowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                  padding: "16px",
                }}
              >
                {gridRowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const rowItems = gridRows[virtualRow.index];
                  const startIndex = virtualRow.index * gridColumns;

                  return (
                    <div
                      key={virtualRow.index}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 16,
                        right: 16,
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                        display: "grid",
                        gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`,
                        gap: "12px",
                      }}
                    >
                      {rowItems.map((item, colIdx) => (
                        <ItemGridTile
                          key={item.id}
                          item={item}
                          index={startIndex + colIdx}
                          allItems={combinedItems}
                          onOpen={handleOpenItem}
                          onContextMenu={handleContextMenu}
                          onPrefetch={prefetchFolder}
                          isFavorite={favoritesStore.isFavorite(item.id)}
                          onToggleFavorite={handleToggleFavorite}
                          shouldStagger={false}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </m.div>
      </AnimatePresence>

          {/* Right Details Slide-Over */}
          {showDetails && (
            <DetailsPanel
              item={detailItem || (selectedItems[0] ? selectedItems[0] : (folderData.folder ? { ...folderData.folder, isFolder: true } : null))}
              onClose={() => setShowDetails(false)}
              folderPathName={folderData.breadcrumbs.map((b) => b.name).join(" / ")}
            />
          )}
        </div>
      </div>

      {/* Hidden file & folder inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFilesUpload(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        webkitdirectory=""
        multiple
        className="hidden"
        onChange={(e) => {
          handleFolderUpload(e.target.files);
          e.target.value = "";
        }}
      />

      {/* Duplicate Resolution Dialog */}
      <DuplicateDialog
        isOpen={duplicatePrompt.isOpen}
        fileName={duplicatePrompt.fileName}
        existingFile={duplicatePrompt.existingFile}
        onSkip={() => {
          duplicatePrompt.resolve?.("skip");
          setDuplicatePrompt((prev) => ({ ...prev, isOpen: false }));
        }}
        onKeepBoth={() => {
          duplicatePrompt.resolve?.("keep_both");
          setDuplicatePrompt((prev) => ({ ...prev, isOpen: false }));
        }}
      />

      {/* Context Menu */}
      <AnimatePresence>
        {contextMenuPos && (
          <ContextMenu
            position={contextMenuPos}
            onClose={() => setContextMenuPos(null)}
            isFolder={contextMenuItem?.isFolder}
            isFavorite={contextMenuItem ? favoritesStore.isFavorite(contextMenuItem.id) : false}
            onOpen={() => {
              if (contextMenuItem?.isFolder) {
                navigate(`/drive/${contextMenuItem.id}`);
              } else if (contextMenuItem) {
                navigate(`/drive${currentFolderId ? `/${currentFolderId}` : ""}?preview=${contextMenuItem.id}`);
              }
            }}
            onPreview={() => {
              if (contextMenuItem && !contextMenuItem.isFolder) {
                navigate(`/drive${currentFolderId ? `/${currentFolderId}` : ""}?preview=${contextMenuItem.id}`);
              }
            }}
            onDownload={() => {
              if (contextMenuItem && !contextMenuItem.isFolder) {
                window.location.href = getDownloadUrl(contextMenuItem.id);
              }
            }}
            onFavorite={() => {
              if (contextMenuItem) {
                favoritesStore.toggle(contextMenuItem);
              }
            }}
            onShare={() => {
              if (contextMenuItem) {
                setShareItem(contextMenuItem);
              }
            }}
            onRename={() => {
              if (contextMenuItem) {
                setRenamingItemId(contextMenuItem.id);
                setRenameValue(contextMenuItem.name);
              }
            }}
            onMove={() => setIsMoveDialogOpen(true)}
            onDetails={() => {
              if (contextMenuItem) {
                setDetailItem(contextMenuItem);
                setShowDetails(true);
              }
            }}
            onDelete={handleDeleteSelected}
          />
        )}
      </AnimatePresence>

      {/* Move To Dialog */}
      <MoveDialog
        isOpen={isMoveDialogOpen}
        onClose={() => setIsMoveDialogOpen(false)}
        onMove={handleMoveItems}
        currentFolderId={currentFolderId}
        itemsToMoveCount={selectionStore.getCount()}
      />

      {/* Upload Tray */}
      <UploadTray
        uploads={uploads}
        onClearDone={() => uploadManager.clearDone()}
      />

      {/* Preview Overlay (Loaded on-demand via Suspense when ?preview= is active) */}
      {searchParams.get("preview") && (
        <Suspense fallback={null}>
          <PreviewOverlay
            items={folderData.files}
            onItemDeleted={() => queryClient.invalidateQueries({ queryKey: ["folder"] })}
            onItemUpdated={() => queryClient.invalidateQueries({ queryKey: ["folder"] })}
          />
        </Suspense>
      )}

      {/* Share Dialog */}
      <ShareDialog
        isOpen={Boolean(shareItem)}
        onClose={() => setShareItem(null)}
        item={shareItem}
        onToast={(msg) => setUndoAction({ message: msg })}
      />

      {/* Undo Toast */}
      <UndoToast action={undoAction} onDismiss={() => setUndoAction(null)} />

      {/* Import Telegram Channel Content Wizard */}
      <ImportWizard
        isOpen={showImportWizard}
        onClose={() => setShowImportWizard(false)}
        onImportComplete={loadContents}
      />

      {/* Delete Confirmation Dialog for Imported Items */}
      <ConfirmDialog
        isOpen={deleteConfirmState.isOpen}
        title="Delete imported items?"
        description={`You are moving ${deleteConfirmState.items.length} ${
          deleteConfirmState.items.length === 1 ? "item" : "items"
        } to trash.`}
        confirmLabel="Move to Trash"
        isDestructive={true}
        checkboxLabel="Also delete original message from Telegram channel"
        checkboxChecked={deleteConfirmState.deleteFromTelegram}
        onCheckboxChange={(checked) =>
          setDeleteConfirmState((prev) => ({ ...prev, deleteFromTelegram: checked }))
        }
        onConfirm={() => {
          const items = deleteConfirmState.items;
          const delTg = deleteConfirmState.deleteFromTelegram;
          setDeleteConfirmState({ isOpen: false, items: [], deleteFromTelegram: false });
          executeDelete(items, delTg);
        }}
        onCancel={() => setDeleteConfirmState({ isOpen: false, items: [], deleteFromTelegram: false })}
      />
    </AppShell>
  );
}


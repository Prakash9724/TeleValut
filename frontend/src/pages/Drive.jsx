import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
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
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { ContextMenu } from "../components/context-menu";
import { DetailsPanel } from "../components/details-panel";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";
import { UploadTray } from "../components/upload-tray";
import { DuplicateDialog } from "../components/duplicate-dialog";
import { ShareDialog } from "../components/share-dialog";
import { PreviewOverlay } from "../features/preview/PreviewOverlay";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { driveApi } from "../lib/api";
import { uploadManager } from "../lib/upload-manager";
import { favoritesStore } from "../lib/features";

export default function Drive() {
  const navigate = useNavigate();
  const params = useParams();
  const currentFolderId = params.folderId || null;

  const [viewMode, setViewMode] = useState("list");
  const [sortField, setSortField] = useState("name");
  const [sortDirection, setSortDirection] = useState("asc");

  const [folderData, setFolderData] = useState({
    folder: null,
    breadcrumbs: [{ id: null, name: "Home" }],
    subfolders: [],
    files: [],
  });

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState(null);

  // Selection state
  const [selectedIds, setSelectedIds] = useState(new Set());
  const lastSelectedIndexRef = useRef(null);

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

  // Hidden file inputs
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const parentRef = useRef(null);

  useEffect(() => {
    const saved = localStorage.getItem("tv_view_mode");
    if (saved) setViewMode(saved);
  }, []);

  const changeViewMode = (mode) => {
    setViewMode(mode);
    localStorage.setItem("tv_view_mode", mode);
  };

  // Load Folder & File Contents
  const loadContents = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      if (currentFolderId) {
        const data = await driveApi.getFolderContents(currentFolderId);
        setFolderData({
          folder: data.folder,
          breadcrumbs: data.breadcrumbs,
          subfolders: data.subfolders,
          files: data.files,
        });
      } else {
        const [subfolders, fileRes] = await Promise.all([
          driveApi.getFolders(null),
          driveApi.getFiles("root"),
        ]);
        setFolderData({
          folder: null,
          breadcrumbs: [{ id: null, name: "Home" }],
          subfolders,
          files: fileRes.files,
        });
      }
    } catch (err) {
      setErrorMessage(err.message || "Failed to load directory.");
    } finally {
      setIsLoading(false);
    }
  }, [currentFolderId]);

  useEffect(() => {
    loadContents();
    setSelectedIds(new Set());
    setRenamingItemId(null);
    setShowInlineNewFolder(false);
  }, [loadContents]);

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
      id: file.id,
      name: file.name,
      isFolder: false,
      size: file.size,
      mime_type: file.mime_type,
      sha256: file.sha256,
      created_at: file.created_at,
      folder_id: file.folder_id,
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

  // Virtualizer for smooth 120fps scrolling
  const rowVirtualizer = useVirtualizer({
    count: combinedItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => (viewMode === "compact" ? 32 : 40),
    overscan: 10,
  });

  // Keyboard navigation & Shortcuts (F2 rename, Delete trash)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.key === "F2") {
        e.preventDefault();
        const selected = Array.from(selectedIds);
        if (selected.length === 1) {
          const item = combinedItems.find((i) => i.id === selected[0]);
          if (item) {
            setRenamingItemId(item.id);
            setRenameValue(item.name);
          }
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedIds.size > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === "a") {
        e.preventDefault();
        setSelectedIds(new Set(combinedItems.map((i) => i.id)));
      } else if (e.key === "Escape") {
        setSelectedIds(new Set());
        setRenamingItemId(null);
        setShowInlineNewFolder(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedIds, combinedItems]);

  // Selection handlers
  const handleItemClick = (e, item, index) => {
    if (renamingItemId === item.id) return;

    if (e.shiftKey && lastSelectedIndexRef.current !== null) {
      const start = Math.min(lastSelectedIndexRef.current, index);
      const end = Math.max(lastSelectedIndexRef.current, index);
      const nextSelected = new Set(selectedIds);
      for (let i = start; i <= end; i++) {
        nextSelected.add(combinedItems[i].id);
      }
      setSelectedIds(nextSelected);
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedIds);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      setSelectedIds(next);
      lastSelectedIndexRef.current = index;
    } else {
      setSelectedIds(new Set([item.id]));
      lastSelectedIndexRef.current = index;
    }
  };

  const handleSelectAll = () => {
    if (selectedIds.size === combinedItems.length && combinedItems.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(combinedItems.map((i) => i.id)));
    }
  };

  // Inline New Folder submit
  const handleInlineNewFolderSubmit = async (e) => {
    e.preventDefault();
    if (!inlineNewFolderName.trim()) return;

    try {
      const created = await driveApi.createFolder(inlineNewFolderName.trim(), currentFolderId);
      setFolderData((prev) => ({
        ...prev,
        subfolders: [created, ...prev.subfolders],
      }));
      setShowInlineNewFolder(false);
      setInlineNewFolderName("");
    } catch {
      // ignore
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

    // Optimistic update
    setFolderData((prev) => {
      if (item.isFolder) {
        return {
          ...prev,
          subfolders: prev.subfolders.map((f) => (f.id === item.id ? { ...f, name: newName } : f)),
        };
      } else {
        return {
          ...prev,
          files: prev.files.map((file) => (file.id === item.id ? { ...file, name: newName } : file)),
        };
      }
    });

    try {
      if (item.isFolder) {
        await driveApi.updateFolder(item.id, { name: newName });
      } else {
        await driveApi.updateFile(item.id, { name: newName });
      }
    } catch {
      loadContents();
    }
  };

  // Delete / Trash
  const handleDeleteSelected = async () => {
    const count = selectedIds.size;
    if (count === 0) return;

    const itemsToDelete = combinedItems.filter((i) => selectedIds.has(i.id));

    // Optimistic removal
    setFolderData((prev) => ({
      ...prev,
      subfolders: prev.subfolders.filter((f) => !selectedIds.has(f.id)),
      files: prev.files.filter((file) => !selectedIds.has(file.id)),
    }));
    setSelectedIds(new Set());

    setUndoAction({
      id: Math.random().toString(),
      message: `${count} ${count === 1 ? "item" : "items"} moved to trash`,
      onUndo: async () => {
        await Promise.all(
          itemsToDelete.map((i) =>
            i.isFolder ? driveApi.restoreFolder(i.id) : driveApi.restoreFile(i.id)
          )
        );
        loadContents();
      },
    });

    try {
      await Promise.all(
        itemsToDelete.map((i) =>
          i.isFolder ? driveApi.deleteFolder(i.id) : driveApi.deleteFile(i.id)
        )
      );
    } catch {
      loadContents();
    }
  };

  // Move items
  const handleMoveItems = async (targetFolderId) => {
    const itemsToMove = combinedItems.filter((i) => selectedIds.has(i.id));
    if (itemsToMove.length === 0) return;

    // Optimistic removal
    setFolderData((prev) => ({
      ...prev,
      subfolders: prev.subfolders.filter((f) => !selectedIds.has(f.id)),
      files: prev.files.filter((file) => !selectedIds.has(file.id)),
    }));
    setSelectedIds(new Set());

    try {
      await Promise.all(
        itemsToMove.map((i) =>
          i.isFolder
            ? driveApi.updateFolder(i.id, { parent_id: targetFolderId })
            : driveApi.updateFile(i.id, { folder_id: targetFolderId })
        )
      );
      loadContents();
    } catch {
      loadContents();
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
        loadContents();
      },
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
    if (!selectedIds.has(item.id)) {
      setSelectedIds(new Set([item.id]));
    }
  };

  const formatSize = (bytes) => {
    if (!bytes || bytes === 0) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const selectedItems = combinedItems.filter((i) => selectedIds.has(i.id));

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
          setSelectedIds(new Set([droppedItem.id]));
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
          {selectedIds.size > 0 ? (
            <div className="flex items-center justify-between w-full text-xs">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="p-1 text-slate hover:text-ink rounded"
                  title="Clear selection"
                >
                  <X className="w-4 h-4" />
                </button>
                <span className="font-semibold text-ink tabular-nums">
                  {selectedIds.size} selected
                </span>
              </div>

              <div className="flex items-center gap-2">
                {selectedIds.size === 1 && !selectedItems[0]?.isFolder && (
                  <a
                    href={`/api/files/${selectedItems[0]?.id}/download`}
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
                    <div
                      key={b.id || "root"}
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
                            setSelectedIds(new Set([data.id]));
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
                    </div>
                  );
                })}
              </nav>

              {/* View Switches & Details Toggle */}
              <div className="flex items-center gap-2 shrink-0">
                <div className="flex items-center border border-rule rounded-input p-0.5 bg-fog">
                  <button
                    type="button"
                    onClick={() => changeViewMode("list")}
                    className={`p-1 rounded transition-colors ${
                      viewMode === "list" ? "bg-sheet text-ink shadow-xs" : "text-slate hover:text-ink"
                    }`}
                    title="Dense list view"
                  >
                    <LayoutList className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => changeViewMode("grid")}
                    className={`p-1 rounded transition-colors ${
                      viewMode === "grid" ? "bg-sheet text-ink shadow-xs" : "text-slate hover:text-ink"
                    }`}
                    title="Grid view"
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => changeViewMode("compact")}
                    className={`p-1 rounded transition-colors ${
                      viewMode === "compact" ? "bg-sheet text-ink shadow-xs" : "text-slate hover:text-ink"
                    }`}
                    title="Compact list view"
                  >
                    <Rows className="w-3.5 h-3.5" />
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
          <div ref={parentRef} className="flex-1 overflow-y-auto flex flex-col">
            {/* Table Header */}
            {viewMode !== "grid" && (
              <div className="grid grid-cols-12 px-4 sm:px-6 py-2 border-b border-rule text-xs font-medium text-slate select-none bg-fog/30 sticky top-0 z-10">
                <div className="col-span-6 sm:col-span-7 flex items-center gap-3">
                  <button type="button" onClick={handleSelectAll} className="p-0.5 text-slate hover:text-ink">
                    {selectedIds.size === combinedItems.length && combinedItems.length > 0 ? (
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
            {showInlineNewFolder && (
              <form
                onSubmit={handleInlineNewFolderSubmit}
                className="grid grid-cols-12 px-4 sm:px-6 h-10 items-center bg-fog/60 border-b border-rule text-xs"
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
                  <button type="submit" className="h-7 px-2.5 bg-ink text-sheet rounded-btn text-xs font-medium">
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowInlineNewFolder(false)}
                    className="h-7 px-2 text-slate hover:text-ink text-xs"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {/* Loading Skeleton */}
            {isLoading ? (
              <div className="p-4 space-y-2">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <div key={n} className="h-10 bg-fog/40 rounded animate-pulse" />
                ))}
              </div>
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
              </div>
            ) : viewMode === "list" || viewMode === "compact" ? (
              /* Virtualized List View */
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const item = combinedItems[virtualRow.index];
                  const isSelected = selectedIds.has(item.id);
                  const isRenaming = renamingItemId === item.id;
                  const isDragTarget = dragOverItemId === item.id;
                  const rowHeight = viewMode === "compact" ? 32 : 40;

                  return (
                    <div
                      key={item.id}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/json", JSON.stringify(item));
                      }}
                      onDragOver={(e) => {
                        if (item.isFolder) {
                          e.preventDefault();
                          setDragOverItemId(item.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (item.isFolder) setDragOverItemId(null);
                      }}
                      onDrop={(e) => {
                        if (item.isFolder) {
                          e.preventDefault();
                          setDragOverItemId(null);
                          try {
                            const data = JSON.parse(e.dataTransfer.getData("application/json"));
                            if (data && data.id && data.id !== item.id) {
                              setSelectedIds(new Set([data.id]));
                              handleMoveItems(item.id);
                            }
                          } catch {
                            // ignore
                          }
                        }
                      }}
                      onClick={(e) => handleItemClick(e, item, virtualRow.index)}
                      onDoubleClick={() => {
                        if (item.isFolder) {
                          navigate(`/drive/${item.id}`);
                        } else {
                          navigate(`/drive${currentFolderId ? `/${currentFolderId}` : ""}?preview=${item.id}`);
                        }
                      }}
                      onContextMenu={(e) => handleContextMenu(e, item)}
                      className={`grid grid-cols-12 px-4 sm:px-6 items-center border-b border-rule text-xs cursor-pointer select-none transition-colors ${
                        isSelected
                          ? "bg-fog/80 text-ink font-medium"
                          : "hover:bg-fog/40 text-ink"
                      } ${isDragTarget ? "border-2 border-marigold bg-marigold/10" : ""}`}
                    >
                      {/* Name Column */}
                      <div className="col-span-6 sm:col-span-7 flex items-center gap-3 min-w-0 pr-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = new Set(selectedIds);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            setSelectedIds(next);
                          }}
                          className="p-0.5 text-slate hover:text-ink shrink-0"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-3.5 h-3.5 text-ink" />
                          ) : (
                            <Square className="w-3.5 h-3.5" />
                          )}
                        </button>

                        {item.isFolder ? (
                          <FolderIcon className="w-4 h-4 text-slate shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate shrink-0" />
                        )}

                        {isRenaming ? (
                          <input
                            type="text"
                            autoFocus
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={() => handleInlineRenameSubmit(item)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleInlineRenameSubmit(item);
                              if (e.key === "Escape") setRenamingItemId(null);
                            }}
                            className="h-6 px-1.5 bg-sheet border border-ink rounded-input text-xs text-ink focus:outline-none w-full max-w-sm"
                          />
                        ) : (
                          <span className="truncate">{item.name}</span>
                        )}
                      </div>

                      {/* Modified Column */}
                      <div className="col-span-3 sm:col-span-3 text-slate tabular-nums truncate">
                        {new Date(item.created_at).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </div>

                      {/* Size Column */}
                      <div className="col-span-3 sm:col-span-2 text-right text-slate tabular-nums pr-1">
                        {item.isFolder ? "—" : formatSize(item.size)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Grid View */
              <div className="p-4 sm:p-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                {combinedItems.map((item, idx) => {
                  const isSelected = selectedIds.has(item.id);

                  return (
                    <div
                      key={item.id}
                      onClick={(e) => handleItemClick(e, item, idx)}
                      onDoubleClick={() => {
                        if (item.isFolder) {
                          navigate(`/drive/${item.id}`);
                        } else {
                          navigate(`/drive${currentFolderId ? `/${currentFolderId}` : ""}?preview=${item.id}`);
                        }
                      }}
                      onContextMenu={(e) => handleContextMenu(e, item)}
                      className={`p-3 rounded-panel border transition-all cursor-pointer flex flex-col justify-between aspect-[4/3] select-none ${
                        isSelected
                          ? "border-ink bg-fog shadow-xs"
                          : "border-rule bg-sheet hover:border-slate/40 hover:bg-fog/20"
                      }`}
                    >
                      <div className="flex items-start justify-between">
                        {item.isFolder ? (
                          <FolderIcon className="w-8 h-8 text-slate stroke-1" />
                        ) : (
                          <FileText className="w-8 h-8 text-slate stroke-1" />
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleContextMenu(e, item);
                          }}
                          className="p-1 hover:bg-fog rounded text-slate"
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div>
                        <p className="text-xs font-medium text-ink truncate">{item.name}</p>
                        <p className="text-[11px] text-slate tabular-nums mt-0.5">
                          {item.isFolder ? "Folder" : formatSize(item.size)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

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
            window.location.href = `/api/files/${contextMenuItem.id}/download`;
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

      {/* Move To Dialog */}
      <MoveDialog
        isOpen={isMoveDialogOpen}
        onClose={() => setIsMoveDialogOpen(false)}
        onMove={handleMoveItems}
        currentFolderId={currentFolderId}
        itemsToMoveCount={selectedIds.size}
      />

      {/* Upload Tray */}
      <UploadTray
        uploads={uploads}
        onClearDone={() => uploadManager.clearDone()}
      />

      {/* Preview Overlay */}
      <PreviewOverlay
        items={folderData.files}
        onItemDeleted={loadContents}
        onItemUpdated={loadContents}
      />

      {/* Share Dialog */}
      <ShareDialog
        isOpen={Boolean(shareItem)}
        onClose={() => setShareItem(null)}
        item={shareItem}
        onToast={(msg) => setUndoAction({ message: msg })}
      />

      {/* Undo Toast */}
      <UndoToast action={undoAction} onDismiss={() => setUndoAction(null)} />
    </AppShell>
  );
}


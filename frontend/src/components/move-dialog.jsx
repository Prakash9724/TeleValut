import React, { useEffect, useState } from "react";
import { Folder as FolderIcon, Plus, X, ChevronRight, ChevronDown, Check } from "lucide-react";
import { driveApi } from "../lib/api";
import { m, AnimatePresence, getDialogTransition } from "../lib/motion";

export function MoveDialog({
  isOpen,
  onClose,
  onMove,
  currentFolderId,
  itemsToMoveCount = 1,
}) {
  const [folders, setFolders] = useState([]);
  const [selectedTargetId, setSelectedTargetId] = useState(null);
  const [expandedFolders, setExpandedFolders] = useState(new Set());
  const [subfolderCache, setSubfolderCache] = useState({});
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      loadRootFolders();
      setSelectedTargetId(null);
      setIsCreatingNew(false);
      setNewFolderName("");
    }
  }, [isOpen]);

  const loadRootFolders = async () => {
    try {
      const rootFolders = await driveApi.getFolders(null);
      setFolders(rootFolders);
    } catch {
      // ignore
    }
  };

  const toggleFolder = async (folderId, e) => {
    e.stopPropagation();
    const next = new Set(expandedFolders);
    if (next.has(folderId)) {
      next.delete(folderId);
    } else {
      next.add(folderId);
      if (!subfolderCache[folderId]) {
        try {
          const subs = await driveApi.getFolders(folderId);
          setSubfolderCache((prev) => ({ ...prev, [folderId]: subs }));
        } catch {
          // ignore
        }
      }
    }
    setExpandedFolders(next);
  };

  const handleCreateFolder = async (e) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;

    setLoading(true);
    try {
      const created = await driveApi.createFolder(newFolderName.trim(), selectedTargetId);
      if (selectedTargetId) {
        setSubfolderCache((prev) => ({
          ...prev,
          [selectedTargetId]: [...(prev[selectedTargetId] || []), created],
        }));
        setExpandedFolders((prev) => new Set(prev).add(selectedTargetId));
      } else {
        setFolders((prev) => [...prev, created]);
      }
      setSelectedTargetId(created.id);
      setIsCreatingNew(false);
      setNewFolderName("");
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 backdrop-blur-xs">
          <m.div
            key="move-dialog"
            {...getDialogTransition()}
            className="bg-sheet border border-rule rounded-panel max-w-md w-full p-4 shadow-xl text-ink space-y-4"
          >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-rule">
          <div>
            <h3 className="text-sm font-semibold tracking-tight text-ink">
              Move {itemsToMoveCount} {itemsToMoveCount === 1 ? "item" : "items"}
            </h3>
            <p className="text-xs text-slate mt-0.5">Select a destination folder in your archive</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate hover:text-ink hover:bg-fog transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Directory Picker Tree */}
        <div className="h-60 overflow-y-auto border border-rule rounded-input p-2 space-y-1 bg-fog/30 text-xs">
          {/* Root Option */}
          <div
            onClick={() => setSelectedTargetId(null)}
            className={`flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${
              selectedTargetId === null ? "bg-ink text-sheet font-medium" : "hover:bg-fog text-ink"
            }`}
          >
            <div className="flex items-center gap-2">
              <FolderIcon className="w-4 h-4 shrink-0" />
              <span>Home (Vault Root)</span>
            </div>
            {selectedTargetId === null && <Check className="w-3.5 h-3.5" />}
          </div>

          {/* Root subfolders */}
          {folders.map((folder) => {
            const isExpanded = expandedFolders.has(folder.id);
            const isSelected = selectedTargetId === folder.id;
            const subItems = subfolderCache[folder.id] || [];

            return (
              <div key={folder.id} className="space-y-0.5">
                <div
                  onClick={() => setSelectedTargetId(folder.id)}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${
                    isSelected ? "bg-ink text-sheet font-medium" : "hover:bg-fog text-ink"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => toggleFolder(folder.id, e)}
                      className="p-0.5 hover:bg-fog/50 rounded text-slate"
                    >
                      {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                    <FolderIcon className="w-4 h-4 shrink-0 text-slate" />
                    <span className="truncate">{folder.name}</span>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5" />}
                </div>

                {isExpanded && subItems.length > 0 && (
                  <div className="pl-6 space-y-0.5 border-l border-rule ml-3.5">
                    {subItems.map((sub) => (
                      <div
                        key={sub.id}
                        onClick={() => setSelectedTargetId(sub.id)}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${
                          selectedTargetId === sub.id ? "bg-ink text-sheet font-medium" : "hover:bg-fog text-ink"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <FolderIcon className="w-3.5 h-3.5 text-slate" />
                          <span className="truncate">{sub.name}</span>
                        </div>
                        {selectedTargetId === sub.id && <Check className="w-3.5 h-3.5" />}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Inline Create Folder in Dialog */}
        {isCreatingNew ? (
          <form onSubmit={handleCreateFolder} className="flex items-center gap-2 text-xs">
            <input
              type="text"
              autoFocus
              placeholder="New folder name"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              className="flex-1 h-8 px-2.5 bg-sheet border border-ink rounded-input text-ink focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !newFolderName.trim()}
              className="h-8 px-3 bg-ink text-sheet rounded-btn font-medium hover:opacity-90 transition-opacity"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setIsCreatingNew(false)}
              className="h-8 px-2.5 text-slate hover:text-ink transition-colors"
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setIsCreatingNew(true)}
            className="flex items-center gap-1.5 text-xs text-slate hover:text-ink transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New folder here</span>
          </button>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-3 border-t border-rule text-xs">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-btn border border-rule bg-sheet text-ink hover:bg-fog font-medium transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onMove(selectedTargetId);
              onClose();
            }}
            disabled={selectedTargetId === currentFolderId}
            className="px-3.5 py-1.5 rounded-btn bg-ink text-sheet hover:opacity-90 font-medium transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Move here
          </button>
        </div>
      </m.div>
    </div>
      )}
    </AnimatePresence>
  );
}


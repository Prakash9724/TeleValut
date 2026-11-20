import React, { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Folder as FolderIcon, ChevronRight, ChevronDown } from "lucide-react";
import { driveApi } from "../lib/api";

export function FolderTree({ onDropOnFolder }) {
  const [rootFolders, setRootFolders] = useState([]);
  const [expanded, setExpanded] = useState(new Set());
  const [childrenCache, setChildrenCache] = useState({});
  const location = useLocation();

  useEffect(() => {
    loadRootFolders();
  }, []);

  const loadRootFolders = async () => {
    try {
      const data = await driveApi.getFolders(null);
      setRootFolders(data);
    } catch {
      // ignore
    }
  };

  const toggleExpand = async (folderId, e) => {
    e.preventDefault();
    e.stopPropagation();

    const next = new Set(expanded);
    if (next.has(folderId)) {
      next.delete(folderId);
    } else {
      next.add(folderId);
      if (!childrenCache[folderId]) {
        try {
          const subs = await driveApi.getFolders(folderId);
          setChildrenCache((prev) => ({ ...prev, [folderId]: subs }));
        } catch {
          // ignore
        }
      }
    }
    setExpanded(next);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDrop = (e, folderId) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const dataStr = e.dataTransfer.getData("application/json");
      if (dataStr) {
        const item = JSON.parse(dataStr);
        onDropOnFolder?.(folderId, item);
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-0.5 text-xs">
      <div className="px-2 py-1 text-[11px] font-semibold text-slate uppercase tracking-wider">
        Folders
      </div>

      {rootFolders.map((f) => {
        const isExp = expanded.has(f.id);
        const isActive = location.pathname === `/drive/${f.id}`;
        const subs = childrenCache[f.id] || [];

        return (
          <div key={f.id} className="space-y-0.5">
            <div
              onDragOver={handleDragOver}
              onDrop={(e) => handleDrop(e, f.id)}
              className={`flex items-center gap-1.5 px-2 py-1.5 rounded-btn transition-colors ${
                isActive
                  ? "bg-fog font-medium text-ink"
                  : "text-slate hover:text-ink hover:bg-fog/50"
              }`}
            >
              <button
                type="button"
                onClick={(e) => toggleExpand(f.id, e)}
                className="p-0.5 hover:bg-sheet rounded text-slate"
              >
                {isExp ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
              </button>
              <Link to={`/drive/${f.id}`} className="flex items-center gap-2 flex-1 truncate">
                <FolderIcon className="w-3.5 h-3.5 text-slate shrink-0" />
                <span className="truncate">{f.name}</span>
              </Link>
            </div>

            {isExp && subs.length > 0 && (
              <div className="pl-5 space-y-0.5 border-l border-rule ml-3.5">
                {subs.map((sub) => {
                  const isSubActive = location.pathname === `/drive/${sub.id}`;
                  return (
                    <div
                      key={sub.id}
                      onDragOver={handleDragOver}
                      onDrop={(e) => handleDrop(e, sub.id)}
                      className={`flex items-center gap-2 px-2 py-1.5 rounded-btn transition-colors ${
                        isSubActive
                          ? "bg-fog font-medium text-ink"
                          : "text-slate hover:text-ink hover:bg-fog/50"
                      }`}
                    >
                      <FolderIcon className="w-3 h-3 text-slate shrink-0" />
                      <Link to={`/drive/${sub.id}`} className="truncate flex-1">
                        {sub.name}
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}


import React, { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Folder as FolderIcon, ChevronRight } from "lucide-react";
import { driveApi } from "../lib/api";
import { m, AnimatePresence, motionEasings, useMotionPreference } from "../lib/motion";

export function FolderTree({ onDropOnFolder }) {
  const [rootFolders, setRootFolders] = useState([]);
  const [expanded, setExpanded] = useState(new Set());
  const [childrenCache, setChildrenCache] = useState({});
  const location = useLocation();
  const { shouldReduceMotion, isSlowMotion } = useMotionPreference();

  useEffect(() => {
    loadRootFolders();
    const handleFoldersChanged = () => {
      loadRootFolders();
      setChildrenCache({});
    };
    window.addEventListener("tv:folders-changed", handleFoldersChanged);
    return () => window.removeEventListener("tv:folders-changed", handleFoldersChanged);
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
      <div className="px-2 py-1 text-[11px] font-semibold text-slate">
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
                className="p-0.5 hover:bg-sheet rounded text-slate btn-press"
              >
                <m.div
                  animate={{ rotate: isExp && !shouldReduceMotion ? 90 : 0 }}
                  transition={{
                    duration: isSlowMotion ? 0.14 * 5 : 0.14,
                    ease: motionEasings.standard,
                  }}
                >
                  <ChevronRight className="w-3 h-3" />
                </m.div>
              </button>
              <Link to={`/drive/${f.id}`} className="flex items-center gap-2 flex-1 truncate">
                <FolderIcon className="w-3.5 h-3.5 text-slate shrink-0" />
                <span className="truncate">{f.name}</span>
              </Link>
            </div>

            <AnimatePresence initial={false}>
              {isExp && subs.length > 0 && (
                <m.div
                  initial={
                    shouldReduceMotion
                      ? { opacity: 0 }
                      : { height: 0, opacity: 0, overflow: "hidden" }
                  }
                  animate={
                    shouldReduceMotion
                      ? { opacity: 1 }
                      : { height: "auto", opacity: 1, overflow: "visible" }
                  }
                  exit={
                    shouldReduceMotion
                      ? { opacity: 0 }
                      : { height: 0, opacity: 0, overflow: "hidden" }
                  }
                  transition={{
                    duration: isSlowMotion ? 0.18 * 5 : 0.18,
                    ease: motionEasings.standard,
                  }}
                  className="pl-5 space-y-0.5 border-l border-rule ml-3.5"
                >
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
                </m.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}


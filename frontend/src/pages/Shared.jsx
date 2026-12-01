import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Share2,
  Copy,
  Check,
  Trash2,
  ExternalLink,
  CheckSquare,
  Square,
  Shield,
  Clock,
  Folder,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { FEATURES, shareStore } from "../lib/features";
import { shareApi } from "../lib/api";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { UndoToast } from "../components/undo-toast";

function formatFileSize(bytes) {
  if (!bytes) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(dateStr) {
  if (!dateStr) return "Never";
  try {
    return new Date(dateStr).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export default function Shared() {
  const [shares, setShares] = useState(() => (FEATURES.ENABLE_BACKEND_SHARE ? [] : shareStore.getAll()));
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [copiedId, setCopiedId] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);

  useEffect(() => {
    if (FEATURES.ENABLE_BACKEND_SHARE) {
      shareApi
        .list()
        .then((res) => setShares(res.links || []))
        .catch(() => setShares([]));
      return undefined;
    }
    return shareStore.subscribe((updated) => setShares([...updated]));
  }, []);

  const handleCopy = (share) => {
    const url = `${window.location.origin}/s/${share.token}`;
    navigator.clipboard.writeText(url);
    setCopiedId(share.id);
    setToastMessage("Link copied");
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleRevokeSingle = async (shareId) => {
    if (FEATURES.ENABLE_BACKEND_SHARE) {
      try {
        await shareApi.revoke(shareId);
        setShares((prev) => prev.filter((s) => s.id !== shareId));
        setToastMessage("Link revoked");
      } catch (err) {
        setToastMessage(err.message || "Failed to revoke link");
      }
      return;
    }
    shareStore.revoke(shareId);
    setToastMessage("Link revoked");
  };

  const handleBulkRevoke = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (FEATURES.ENABLE_BACKEND_SHARE) {
      try {
        await Promise.all(ids.map((id) => shareApi.revoke(id)));
        const idSet = new Set(ids);
        setShares((prev) => prev.filter((s) => !idSet.has(s.id)));
        setSelectedIds(new Set());
        setToastMessage(`${ids.length} link${ids.length > 1 ? "s" : ""} revoked`);
      } catch (err) {
        setToastMessage(err.message || "Failed to revoke links");
      }
      return;
    }
    shareStore.bulkRevoke(ids);
    setSelectedIds(new Set());
    setToastMessage(`${ids.length} link${ids.length > 1 ? "s" : ""} revoked`);
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (selectedIds.size === shares.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(shares.map((s) => s.id)));
    }
  };

  return (
    <AppShell activeNav="shared">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden select-none">
        {/* Top Header */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-ink">Shared Links</h1>
            <span className="text-xs text-slate tabular-nums">({shares.length})</span>
          </div>

          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={handleBulkRevoke}
              className="px-3 py-1 bg-fault text-sheet text-xs font-medium rounded-btn hover:opacity-90 flex items-center gap-1.5 transition-opacity"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Revoke selected ({selectedIds.size})</span>
            </button>
          )}
        </div>

        {/* Links Table */}
        <div className="flex-1 overflow-y-auto">
          {shares.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <Share2 className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">No shared links yet</h3>
              <p className="text-xs text-slate">
                Generate share links from any file or folder in your drive to share them with others.
              </p>
            </div>
          ) : (
            <div className="w-full bg-sheet border-t border-rule divide-y divide-rule/60 text-xs text-ink">
              {/* Header */}
              <div className="sticky top-0 bg-sheet/95 backdrop-blur z-10 grid grid-cols-12 px-6 h-9 items-center text-slate font-medium border-b border-rule">
                <div className="col-span-5 flex items-center gap-3">
                  <button type="button" onClick={selectAll} className="p-0.5 text-slate hover:text-ink">
                    {selectedIds.size > 0 && selectedIds.size === shares.length ? (
                      <CheckSquare className="w-3.5 h-3.5 text-ink" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <span>Item</span>
                </div>
                <div className="col-span-2">Created</div>
                <div className="col-span-2">Expires</div>
                <div className="col-span-1 text-center">Status</div>
                <div className="col-span-2 text-right">Actions</div>
              </div>

              {/* Rows */}
              {shares.map((share) => {
                const isSelected = selectedIds.has(share.id);
                const isExpired = share.expires_at && new Date(share.expires_at).getTime() < Date.now();
                const isRevoked = share.is_revoked;
                const statusLabel = isRevoked ? "Revoked" : isExpired ? "Expired" : "Active";
                const statusColor = isRevoked || isExpired ? "text-slate bg-fog" : "text-ink bg-fog border-rule font-medium";

                return (
                  <div
                    key={share.id}
                    className={`h-11 grid grid-cols-12 px-6 items-center transition-colors ${
                      isSelected ? "bg-fog/80" : "hover:bg-fog/40"
                    }`}
                  >
                    {/* Item Name */}
                    <div className="col-span-5 flex items-center gap-3 min-w-0 pr-2">
                      <button
                        type="button"
                        onClick={() => toggleSelect(share.id)}
                        className="p-0.5 text-slate hover:text-ink shrink-0"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-3.5 h-3.5 text-ink" />
                        ) : (
                          <Square className="w-3.5 h-3.5" />
                        )}
                      </button>

                      {share.is_folder ? (
                        <Folder className="w-4 h-4 text-slate shrink-0" />
                      ) : (
                        <FileTypeIcon mimeType={share.mime_type} fileName={share.item_name} size={16} />
                      )}

                      <div className="min-w-0">
                        <p className="truncate font-medium">{share.item_name}</p>
                        <p className="text-[10px] text-slate tabular-nums">
                          {formatFileSize(share.item_size)}
                          {share.has_password && " • Password"}
                        </p>
                      </div>
                    </div>

                    {/* Created */}
                    <div className="col-span-2 text-slate tabular-nums">
                      {formatDate(share.created_at)}
                    </div>

                    {/* Expires */}
                    <div className="col-span-2 text-slate tabular-nums">
                      {formatDate(share.expires_at)}
                    </div>

                    {/* Status Badge */}
                    <div className="col-span-1 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] border ${statusColor}`}>
                        {statusLabel}
                      </span>
                    </div>

                    {/* Actions */}
                    <div className="col-span-2 flex items-center justify-end gap-1">
                      {!isRevoked && (
                        <button
                          type="button"
                          onClick={() => handleCopy(share)}
                          className="p-1.5 hover:bg-fog rounded text-slate hover:text-ink"
                          title="Copy Link"
                        >
                          {copiedId === share.id ? (
                            <Check className="w-3.5 h-3.5 text-slate" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      {!isRevoked && (
                        <button
                          type="button"
                          onClick={() => handleRevokeSingle(share.id)}
                          className="p-1.5 hover:bg-fault/10 rounded text-slate hover:text-fault transition-colors"
                          title="Revoke link"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {toastMessage && (
        <UndoToast message={toastMessage} onClose={() => setToastMessage(null)} />
      )}
    </AppShell>
  );
}


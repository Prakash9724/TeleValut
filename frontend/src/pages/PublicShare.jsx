import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Lock,
  Download,
  AlertCircle,
  Clock,
  Eye,
  EyeOff,
  RefreshCw,
  Folder,
} from "lucide-react";
import { shareStore } from "../lib/features";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { useThumbnail } from "../features/media/useThumbnail";

function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function PublicShare() {
  const { token } = useParams();

  const [state, setState] = useState("loading"); // "loading" | "password_required" | "access_granted" | "expired" | "revoked" | "not_found" | "rate_limited"
  const [shareData, setShareData] = useState(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);

  // Set robots noindex meta
  useEffect(() => {
    let metaRobots = document.querySelector('meta[name="robots"]');
    if (!metaRobots) {
      metaRobots = document.createElement("meta");
      metaRobots.name = "robots";
      document.head.appendChild(metaRobots);
    }
    metaRobots.content = "noindex, nofollow";

    return () => {
      metaRobots.content = "index, follow";
    };
  }, []);

  // Inspect share link
  useEffect(() => {
    setState("loading");
    setPasswordError("");

    // Look up share link from store
    const record = shareStore.getByToken(token);

    if (!record) {
      setState("not_found");
      return;
    }

    if (record.is_revoked) {
      setState("revoked");
      return;
    }

    if (record.expires_at && new Date(record.expires_at).getTime() < Date.now()) {
      setState("expired");
      return;
    }

    setShareData(record);
    document.title = `${record.item_name} — TeleVault Shared`;

    if (record.has_password) {
      setState("password_required");
    } else {
      setState("access_granted");
    }
  }, [token]);

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    if (!shareData || isVerifying) return;

    setIsVerifying(true);
    setPasswordError("");

    // Simulate safe verification with attempt delay
    await new Promise((r) => setTimeout(r, 600));

    if (shareData.password_plain && shareData.password_plain === password) {
      setState("access_granted");
    } else {
      setPasswordError("Incorrect password. Please try again.");
    }
    setIsVerifying(false);
  };

  const handleDownload = () => {
    if (!shareData) return;
    if (shareData.file_id) {
      window.location.href = `/api/files/${shareData.file_id}/download`;
    }
  };

  return (
    <div className="min-h-screen bg-fog text-ink flex flex-col font-sans select-none">
      {/* Minimal Top Header (No Vault links / owner details) */}
      <header className="h-12 bg-sheet border-b border-rule px-6 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight">TeleVault</span>
          <span className="text-xs text-slate px-1.5 py-0.5 rounded bg-fog border border-rule/60">
            Shared
          </span>
        </div>
      </header>

      {/* Main Content State Router */}
      <main className="flex-1 flex items-center justify-center p-4">
        {state === "loading" && (
          <div className="flex flex-col items-center gap-2 text-slate text-xs">
            <RefreshCw className="w-5 h-5 animate-spin" />
            <span>Loading shared item...</span>
          </div>
        )}

        {state === "not_found" && (
          <div className="bg-sheet border border-rule rounded-panel p-8 max-w-sm w-full text-center shadow-sm">
            <AlertCircle className="w-10 h-10 text-slate mx-auto mb-3" />
            <h2 className="text-sm font-semibold mb-1">Share link not found</h2>
            <p className="text-xs text-slate">
              This link may have been mistyped, deleted, or never existed.
            </p>
          </div>
        )}

        {state === "revoked" && (
          <div className="bg-sheet border border-rule rounded-panel p-8 max-w-sm w-full text-center shadow-sm">
            <AlertCircle className="w-10 h-10 text-slate mx-auto mb-3" />
            <h2 className="text-sm font-semibold mb-1">Link revoked</h2>
            <p className="text-xs text-slate">
              Access to this shared item was revoked by the sender.
            </p>
          </div>
        )}

        {state === "expired" && (
          <div className="bg-sheet border border-rule rounded-panel p-8 max-w-sm w-full text-center shadow-sm">
            <Clock className="w-10 h-10 text-slate mx-auto mb-3" />
            <h2 className="text-sm font-semibold mb-1">Link expired</h2>
            <p className="text-xs text-slate">
              This share link has passed its expiration date.
            </p>
          </div>
        )}

        {state === "password_required" && (
          <form
            onSubmit={handlePasswordSubmit}
            className="bg-sheet border border-rule rounded-panel p-6 max-w-sm w-full shadow-sm text-xs space-y-4"
          >
            <div className="text-center">
              <div className="w-10 h-10 rounded-full bg-fog border border-rule flex items-center justify-center mx-auto mb-2 text-slate">
                <Lock className="w-4 h-4" />
              </div>
              <h2 className="text-sm font-semibold text-ink">Password Protected</h2>
              <p className="text-[11px] text-slate mt-0.5">
                Enter the password provided by the sender to access this item.
              </p>
            </div>

            <div className="space-y-1">
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter access password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-8 px-2.5 pr-8 bg-fog border border-rule rounded-input text-xs text-ink focus:outline-none focus:border-ink"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((p) => !p)}
                  className="absolute right-2 top-2 p-0.5 text-slate hover:text-ink"
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              {passwordError && (
                <p className="text-[11px] text-fault mt-1">{passwordError}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={!password.trim() || isVerifying}
              className="w-full h-8 bg-ink text-sheet rounded-btn font-medium hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center justify-center gap-1.5"
            >
              {isVerifying && <RefreshCw className="w-3 h-3 animate-spin" />}
              <span>Unlock item</span>
            </button>
          </form>
        )}

        {state === "access_granted" && shareData && (
          <div className="bg-sheet border border-rule rounded-panel max-w-xl w-full p-6 shadow-md text-ink flex flex-col items-center text-center">
            {/* File Type Icon or Preview */}
            <div className="w-16 h-16 rounded-panel bg-fog border border-rule flex items-center justify-center mb-4">
              {shareData.is_folder ? (
                <Folder className="w-8 h-8 text-slate stroke-1" />
              ) : (
                <FileTypeIcon
                  mimeType={shareData.mime_type}
                  fileName={shareData.item_name}
                  size={32}
                />
              )}
            </div>

            <h1 className="text-base font-semibold truncate max-w-md mb-1" title={shareData.item_name}>
              {shareData.item_name}
            </h1>
            <p className="text-xs text-slate tabular-nums mb-6">
              {shareData.is_folder ? "Shared Folder" : formatFileSize(shareData.item_size)}
            </p>

            {/* Actions */}
            {shareData.allow_download && (
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-2 px-5 py-2 bg-ink text-sheet text-xs font-semibold rounded-btn hover:opacity-90 transition-opacity"
              >
                <Download className="w-4 h-4" />
                <span>Download {shareData.is_folder ? "ZIP" : "File"}</span>
              </button>
            )}

            {!shareData.allow_download && (
              <span className="text-xs text-slate italic bg-fog px-3 py-1 rounded">
                Direct downloading is restricted by the sender.
              </span>
            )}
          </div>
        )}
      </main>
    </div>
  );
}


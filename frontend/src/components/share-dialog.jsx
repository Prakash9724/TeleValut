import React, { useEffect, useState, lazy, Suspense } from "react";
import {
  X,
  Share2,
  Copy,
  Check,
  Shield,
  Eye,
  EyeOff,
  Trash2,
  Calendar,
  AlertCircle,
  ExternalLink,
} from "lucide-react";
import { FEATURES, shareStore } from "../lib/features";
import { shareApi } from "../lib/api";
import { m, AnimatePresence, getDialogTransition } from "../lib/motion";

const LazyQRCode = lazy(() => import("qrcode.react").then((m) => ({ default: m.QRCodeSVG })));

function checkPasswordStrength(pwd) {
  if (!pwd) return { label: "", color: "" };
  if (pwd.length < 6) return { label: "Weak (min 6 chars)", color: "text-fault" };
  if (pwd.length < 10) return { label: "Moderate", color: "text-marigold" };
  return { label: "Strong", color: "text-slate font-medium" };
}

export function ShareDialog({
  isOpen,
  onClose,
  item,
  onToast,
}) {
  const [expiryOption, setExpiryOption] = useState("7"); // "never", "1", "7", "30", "custom"
  const [customDate, setCustomDate] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [allowDownload, setAllowDownload] = useState(true);
  const [activeShare, setActiveShare] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (isOpen && item) {
      setPassword("");
      setCopied(false);
      if (FEATURES.ENABLE_BACKEND_SHARE) {
        shareApi
          .list()
          .then((res) => {
            if (cancelled) return;
            const links = res.links || [];
            const existing = links.find(
              (s) => (s.file_id === item.id || s.folder_id === item.id) && !s.is_revoked && !s.is_expired
            );
            setActiveShare(existing || null);
          })
          .catch(() => {
            if (!cancelled) setActiveShare(null);
          });
      } else {
        const allShares = shareStore.getAll();
        const existing = allShares.find(
          (s) => (s.file_id === item.id || s.folder_id === item.id) && !s.is_revoked
        );
        setActiveShare(existing || null);
      }
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, item]);

  if (!isOpen || !item) return null;

  const isFolder = Boolean(item.isFolder || item.is_folder || item.type === "folder" || ("subfolders_count" in item && !("mime_type" in item)));

  const handleCreateShare = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (FEATURES.ENABLE_BACKEND_SHARE) {
        const payload = {
          file_id: !isFolder ? item.id : null,
          folder_id: isFolder ? item.id : null,
          password: password.trim() || null,
          allow_download: allowDownload,
        };
        if (expiryOption === "custom" && customDate) {
          payload.expires_at = new Date(`${customDate}T23:59:59`).toISOString();
        } else if (expiryOption !== "never" && !Number.isNaN(Number(expiryOption))) {
          payload.expires_in_days = Number(expiryOption);
        }
        const newLink = await shareApi.create(payload);
        setActiveShare(newLink);
        onToast?.("Share link created");
        return;
      }

      const expiresIn = expiryOption === "custom" ? customDate : expiryOption;
      const newLink = shareStore.createLink({
        file: !isFolder ? item : null,
        folder: isFolder ? item : null,
        expiresInDays: expiresIn,
        password: password.trim() || null,
        allowDownload,
      });
      setActiveShare(newLink);
      onToast?.("Share link created");
    } catch (err) {
      alert("Failed to create link: " + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevokeShare = async () => {
    if (!activeShare || isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (FEATURES.ENABLE_BACKEND_SHARE) {
        await shareApi.revoke(activeShare.id);
      } else {
        shareStore.revoke(activeShare.id);
      }
      setActiveShare(null);
      onToast?.("Share link revoked");
    } catch (err) {
      alert("Failed to revoke link: " + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const shareUrl = activeShare
    ? `${window.location.origin}/s/${activeShare.token}`
    : "";

  const handleCopy = () => {
    if (!shareUrl) return;
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    onToast?.("Link copied");
    setTimeout(() => setCopied(false), 2000);
  };

  const strength = checkPasswordStrength(password);

  return (
    <AnimatePresence>
      {isOpen && item && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Share Item"
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <m.div
            key="share-dialog"
            {...getDialogTransition()}
            className="bg-sheet border border-rule rounded-panel shadow-2xl max-w-md w-full p-6 text-ink relative"
          >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-rule">
          <div className="flex items-center gap-2">
            <Share2 className="w-4 h-4 text-slate" />
            <h3 className="text-sm font-semibold truncate max-w-[280px]">
              Share "{item.name}"
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-fog rounded text-slate hover:text-ink transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Existing Active Share View */}
        {activeShare ? (
          <div className="py-4 space-y-4 text-xs">
            <div className="p-3 bg-fog/70 border border-rule rounded-panel space-y-2">
              <span className="text-[11px] font-semibold text-slate uppercase tracking-wider">
                Active Public Link
              </span>
              <div className="flex items-center gap-2 bg-sheet border border-rule rounded-input px-2.5 py-1.5">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="w-full bg-transparent text-xs text-ink focus:outline-none font-mono"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="p-1 hover:bg-fog rounded text-slate hover:text-ink shrink-0"
                  title="Copy Link"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-slate" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>

              {/* Status details */}
              <div className="flex items-center justify-between text-[11px] text-slate pt-1">
                <span>
                  {activeShare.expires_at
                    ? `Expires: ${new Date(activeShare.expires_at).toLocaleDateString()}`
                    : "No expiration"}
                </span>
                <span>{activeShare.has_password ? "Password protected" : "Public access"}</span>
              </div>
            </div>

            {/* QR Code */}
            <div className="flex flex-col items-center justify-center py-2">
              <div className="p-2 bg-white rounded border border-rule shadow-xs">
                <Suspense fallback={<div className="w-[110px] h-[110px] bg-fog animate-pulse" />}>
                  <LazyQRCode value={shareUrl} size={110} level="M" />
                </Suspense>
              </div>
              <span className="text-[11px] text-slate mt-2">Scan with camera to open</span>
            </div>

            {/* Revoke Action */}
            <div className="pt-2 flex justify-between items-center border-t border-rule">
              <a
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-slate hover:text-ink hover:underline text-xs"
              >
                <span>Open link</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={handleRevokeShare}
                className="px-3 py-1.5 bg-fog hover:bg-fault/10 text-fault rounded-btn font-medium transition-colors inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Revoke link</span>
              </button>
            </div>
          </div>
        ) : (
          /* Create New Share View */
          <div className="py-4 space-y-4 text-xs">
            {/* Expiry Selector */}
            <div className="space-y-1.5">
              <label className="font-medium text-slate">Link Expiration</label>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { id: "1", label: "1 day" },
                  { id: "7", label: "7 days" },
                  { id: "30", label: "30 days" },
                  { id: "never", label: "Never" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExpiryOption(opt.id)}
                    className={`py-1.5 px-2 rounded-btn font-medium border text-center transition-colors ${
                      expiryOption === opt.id
                        ? "border-ink bg-fog text-ink"
                        : "border-rule bg-sheet text-slate hover:bg-fog/50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Password Protection */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-medium text-slate">Password (Optional)</label>
                {strength.label && (
                  <span className={`text-[11px] ${strength.color}`}>{strength.label}</span>
                )}
              </div>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Set an access password"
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
            </div>

            {/* Allow Download Toggle */}
            <div className="flex items-center justify-between py-1 border-t border-rule/50 pt-2">
              <div>
                <p className="font-medium text-ink">Allow downloads</p>
                <p className="text-[11px] text-slate">Visitors can save a copy of this file</p>
              </div>
              <input
                type="checkbox"
                checked={allowDownload}
                onChange={(e) => setAllowDownload(e.target.checked)}
                className="w-4 h-4 accent-ink cursor-pointer"
              />
            </div>

            {/* Create Action */}
            <div className="pt-2 flex justify-end gap-2 border-t border-rule">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-btn border border-rule hover:bg-fog text-slate"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateShare}
                className="px-4 py-1.5 bg-ink text-sheet rounded-btn font-medium hover:opacity-90 transition-opacity"
              >
                Create link
              </button>
            </div>
          </div>
        )}
        </m.div>
      </div>
      )}
    </AnimatePresence>
  );
}


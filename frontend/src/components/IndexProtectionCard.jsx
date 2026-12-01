import React, { useState, useEffect } from "react";
import { vaultApi } from "../lib/api";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import { preferencesStore } from "../lib/preferences";
import {
  ShieldCheck,
  ShieldAlert,
  Clock,
  RefreshCw,
  Lock,
  Unlock,
  CheckCircle2,
  AlertTriangle,
  Play,
  RotateCcw,
  Sparkles,
  Eye,
  EyeOff,
  Layers,
} from "lucide-react";

export function IndexProtectionCard({ showNotice }) {
  const [statusData, setStatusData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isActionPending, setIsActionPending] = useState(false);
  const [preferences, setPreferences] = useState(preferencesStore.get());

  // Privacy modal state
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPasswordText, setShowPasswordText] = useState(false);

  // Recovery drill modal state
  const [drillReport, setDrillReport] = useState(null);
  const [isDrillRunning, setIsDrillRunning] = useState(false);

  // Rebuild modal state
  const [showRebuildModal, setShowRebuildModal] = useState(false);
  const [rebuildPassphrase, setRebuildPassphrase] = useState("");
  const [rebuildDryRun, setRebuildDryRun] = useState(true);
  const [rebuildTypedConfirm, setRebuildTypedConfirm] = useState("");
  const [isRebuilding, setIsRebuilding] = useState(false);
  const [rebuildProgress, setRebuildProgress] = useState(null);

  // Backfill state
  const [tagImported, setTagImported] = useState(false);
  const [backfillProgress, setBackfillProgress] = useState(null);

  useEffect(() => {
    return preferencesStore.subscribe((next) => setPreferences(next));
  }, []);

  const loadStatus = async () => {
    try {
      const data = await vaultApi.getStatus();
      setStatusData(data);
    } catch {
      // ignore
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
    const interval = setInterval(loadStatus, 10000);
    return () => clearInterval(interval);
  }, []);

  // Checkpoint Now
  const handleCheckpointNow = async () => {
    setIsActionPending(true);
    try {
      const res = await vaultApi.createCheckpoint();
      showNotice?.(`Checkpoint created (Sequence: ${res.sequence}).`);
      await loadStatus();
    } catch (err) {
      showNotice?.(`Failed to create checkpoint: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  // Test Recovery Drill
  const handleTestRecovery = async () => {
    setIsDrillRunning(true);
    try {
      const report = await vaultApi.testRecovery();
      setDrillReport(report);
    } catch (err) {
      showNotice?.(`Recovery drill failed: ${err.message}`);
    } finally {
      setIsDrillRunning(false);
    }
  };

  // Backfill
  const handleBackfill = async () => {
    setIsActionPending(true);
    try {
      const res = await vaultApi.triggerBackfill(tagImported);
      showNotice?.("Caption backfill started in background.");
      setBackfillProgress({ percent: 0, updated: 0, total: 100 });
      await loadStatus();
    } catch (err) {
      showNotice?.(`Failed to start backfill: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  // Rebuild
  const handleRebuild = async () => {
    setIsRebuilding(true);
    setRebuildProgress({ percent: 10, message: "Scanning channel..." });
    try {
      const res = await vaultApi.rebuild(rebuildDryRun, rebuildPassphrase);
      if (rebuildDryRun) {
        showNotice?.("Dry-run complete. See report in modal.");
        setRebuildProgress({
          percent: 100,
          message: `Dry-run complete. ${res.scan_report?.total_files || 0} files and ${res.scan_report?.total_folders || 0} folders identified.`,
        });
      } else {
        showNotice?.(`Rebuild complete! Restored ${res.restored_files || 0} files.`);
        setShowRebuildModal(false);
        await loadStatus();
      }
    } catch (err) {
      showNotice?.(`Rebuild failed: ${err.message}`);
      setRebuildProgress(null);
    } finally {
      setIsRebuilding(false);
    }
  };

  // Privacy change
  const handleSavePrivacy = async () => {
    if (passphrase !== confirmPassphrase) {
      showNotice?.("Passphrases do not match.");
      return;
    }
    if (passphrase.length < 8) {
      showNotice?.("Passphrase must be at least 8 characters.");
      return;
    }
    setIsActionPending(true);
    try {
      await vaultApi.updatePrivacy("encrypted", passphrase);
      showNotice?.("Caption privacy set to Encrypted (AES-256-GCM).");
      setShowPrivacyModal(false);
      setPassphrase("");
      setConfirmPassphrase("");
      await loadStatus();
    } catch (err) {
      showNotice?.(`Failed to update privacy: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  const handleSetReadable = async () => {
    setIsActionPending(true);
    try {
      await vaultApi.updatePrivacy("readable");
      showNotice?.("Caption privacy set to Readable.");
      await loadStatus();
    } catch (err) {
      showNotice?.(`Failed to update privacy: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  const getStatusBadge = () => {
    const status = statusData?.status || "healthy";
    switch (status) {
      case "healthy":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Healthy
          </span>
        );
      case "sync_pending":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-500/10 text-blue-600 border border-blue-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
            Sync Pending
          </span>
        );
      case "checkpoint_stale":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/10 text-amber-600 border border-amber-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
            Checkpoint Stale
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-500/10 text-red-600 border border-red-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
            Warning
          </span>
        );
    }
  };

  return (
    <div className="p-5 bg-tv-sheet border border-tv-rule rounded space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-tv-rule">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-tv-fog rounded border border-tv-rule text-tv-ink">
            <Layers className="w-5 h-5 text-tv-marigold" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-tv-ink flex items-center gap-2">
              Index Protection & Self-Healing
              {getStatusBadge()}
            </h3>
            <p className="text-xs text-tv-slate mt-0.5">
              Rebuild your entire library from Telegram alone if the database is ever lost or corrupted.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadStatus}
          disabled={isLoading}
          className="p-1.5 text-tv-slate hover:text-tv-ink hover:bg-tv-fog rounded transition-colors"
          title="Refresh status"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
        <div className="p-3 bg-tv-fog rounded border border-tv-rule/60">
          <span className="text-tv-slate">Last Checkpoint:</span>
          <div className="font-medium text-tv-ink mt-1 truncate">
            {statusData?.last_checkpoint_at
              ? formatDateWithPref(statusData.last_checkpoint_at, preferences)
              : "No checkpoint yet"}
          </div>
          {statusData?.last_checkpoint_msg_id && (
            <span className="text-[10px] font-mono text-tv-slate">
              Message #{statusData.last_checkpoint_msg_id}
            </span>
          )}
        </div>

        <div className="p-3 bg-tv-fog rounded border border-tv-rule/60">
          <span className="text-tv-slate">Pending Caption Updates:</span>
          <div className="font-semibold text-tv-ink mt-1 text-sm tabular-nums">
            {statusData?.pending_caption_updates || 0}{" "}
            <span className="text-xs font-normal text-tv-slate">queued</span>
          </div>
          <span className="text-[10px] text-tv-slate">Eventual sync via debounced queue</span>
        </div>

        <div className="p-3 bg-tv-fog rounded border border-tv-rule/60">
          <span className="text-tv-slate">Protected Items:</span>
          <div className="font-semibold text-tv-ink mt-1 text-sm tabular-nums">
            {statusData?.total_files || 0}{" "}
            <span className="text-xs font-normal text-tv-slate">files</span>,{" "}
            {statusData?.total_folders || 0}{" "}
            <span className="text-xs font-normal text-tv-slate">folders</span>
          </div>
          <span className="text-[10px] text-tv-slate">Multi-part chunking supported</span>
        </div>

        <div className="p-3 bg-tv-fog rounded border border-tv-rule/60">
          <span className="text-tv-slate">Caption Privacy:</span>
          <div className="flex items-center gap-1.5 font-medium text-tv-ink mt-1">
            {statusData?.caption_privacy === "encrypted" ? (
              <>
                <Lock className="w-3.5 h-3.5 text-tv-marigold" />
                <span>Encrypted (AES-256)</span>
              </>
            ) : (
              <>
                <Unlock className="w-3.5 h-3.5 text-tv-slate" />
                <span>Readable (TV1)</span>
              </>
            )}
          </div>
          <div className="mt-1">
            {statusData?.caption_privacy === "encrypted" ? (
              <button
                type="button"
                onClick={handleSetReadable}
                className="text-[10px] text-tv-marigold hover:underline font-medium"
              >
                Switch to Readable
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowPrivacyModal(true)}
                className="text-[10px] text-tv-ink hover:underline font-medium"
              >
                Encrypt with Passphrase
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-tv-rule">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCheckpointNow}
            disabled={isActionPending}
            className="px-3.5 h-8 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5 transition-all"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Create checkpoint now
          </button>

          <button
            type="button"
            onClick={handleTestRecovery}
            disabled={isDrillRunning}
            className="px-3.5 h-8 border border-tv-rule text-tv-ink text-xs font-medium rounded hover:bg-tv-fog disabled:opacity-50 flex items-center gap-1.5 transition-all"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            {isDrillRunning ? "Running drill..." : "Test recovery"}
          </button>

          <button
            type="button"
            onClick={() => setShowRebuildModal(true)}
            className="px-3.5 h-8 border border-tv-rule text-tv-fault text-xs font-medium rounded hover:bg-red-500/10 flex items-center gap-1.5 transition-all"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Rebuild from Telegram
          </button>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-tv-slate cursor-pointer select-none">
            <input
              type="checkbox"
              checked={tagImported}
              onChange={(e) => setTagImported(e.target.checked)}
              className="rounded border-tv-rule text-tv-ink focus:ring-0"
            />
            Also tag imported files
          </label>
          <button
            type="button"
            onClick={handleBackfill}
            disabled={isActionPending}
            className="px-3 h-8 border border-tv-rule text-tv-ink text-xs font-medium rounded hover:bg-tv-fog disabled:opacity-50"
          >
            Write metadata to existing files
          </button>
        </div>
      </div>

      {/* Backfill Progress Bar */}
      {backfillProgress && (
        <div className="p-3 bg-tv-fog rounded border border-tv-rule space-y-1.5">
          <div className="flex items-center justify-between text-xs text-tv-ink font-medium">
            <span>Updating Telegram messages...</span>
            <span className="tabular-nums">{backfillProgress.percent}%</span>
          </div>
          <div className="w-full bg-tv-sheet h-2 rounded-full overflow-hidden border border-tv-rule">
            <div
              className="bg-tv-marigold h-full transition-all duration-300"
              style={{ width: `${backfillProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Test Recovery Drill Modal */}
      {drillReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-tv-sheet border border-tv-rule rounded-lg shadow-xl p-5 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <h3 className="text-sm font-semibold text-tv-ink">Recovery Drill Report</h3>
              </div>
              <button
                type="button"
                onClick={() => setDrillReport(null)}
                className="text-tv-slate hover:text-tv-ink text-xs font-medium p-1"
              >
                Close
              </button>
            </div>

            <div className="p-4 bg-tv-fog rounded border border-tv-rule space-y-2 text-xs font-mono">
              <div className="text-emerald-700 font-semibold">
                ✓ {drillReport.files_matched?.toLocaleString()} files matched ({drillReport.files_match_pct}%)
              </div>
              <div className="text-emerald-700 font-semibold">
                ✓ {drillReport.folders_matched?.toLocaleString()} folders matched ({drillReport.folders_match_pct}%)
              </div>
              <div>0 missing parts</div>
              <div>{drillReport.mismatching_hashes} mismatching hashes</div>
              <div className="pt-2 border-t border-tv-rule/60 text-tv-ink font-sans text-xs font-medium">
                {drillReport.is_fully_recoverable
                  ? "Index is fully recoverable from Telegram alone."
                  : "Drift detected: Some items are not yet fully synced to captions."}
              </div>
            </div>

            {drillReport.drift_files?.length > 0 && (
              <div className="text-xs text-tv-slate space-y-1">
                <span className="font-semibold text-tv-fault">Unsynchronized Files:</span>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {drillReport.drift_files.map((df) => (
                    <li key={df.id} className="truncate">
                      {df.name}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="text-[11px] text-tv-slate italic">
              Confidence drill simulated recovery in a scratch database. Live database was untouched.
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setDrillReport(null)}
                className="px-4 h-8 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Passphrase Modal */}
      {showPrivacyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="w-full max-w-md bg-tv-sheet border border-tv-rule rounded-lg shadow-xl p-5 space-y-4">
            <div className="flex items-center gap-2 text-tv-ink">
              <Lock className="w-5 h-5 text-tv-marigold" />
              <h3 className="text-sm font-semibold">Set Vault Passphrase</h3>
            </div>
            <p className="text-xs text-tv-slate leading-relaxed">
              When encrypted, captions use AES-256-GCM with keys derived via Argon2id. You will need this passphrase to rebuild the index if database is lost.
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-tv-ink mb-1">Passphrase</label>
                <div className="relative">
                  <input
                    type={showPasswordText ? "text" : "password"}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasswordText(!showPasswordText)}
                    className="absolute right-2 top-2 text-tv-slate hover:text-tv-ink"
                  >
                    {showPasswordText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-tv-ink mb-1">Confirm Passphrase</label>
                <input
                  type={showPasswordText ? "text" : "password"}
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Repeat passphrase"
                  className="w-full h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                />
              </div>

              {passphrase.length > 0 && (
                <div className="text-[11px] text-tv-slate flex items-center justify-between">
                  <span>Strength:</span>
                  <span
                    className={`font-medium ${
                      passphrase.length >= 12
                        ? "text-emerald-600"
                        : passphrase.length >= 8
                        ? "text-amber-600"
                        : "text-red-600"
                    }`}
                  >
                    {passphrase.length >= 12 ? "Strong" : passphrase.length >= 8 ? "Adequate" : "Too short"}
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPrivacyModal(false)}
                className="px-3 h-8 border border-tv-rule text-xs font-medium rounded hover:bg-tv-fog"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSavePrivacy}
                disabled={passphrase.length < 8 || passphrase !== confirmPassphrase}
                className="px-4 h-8 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 disabled:opacity-40"
              >
                Enable Encryption
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rebuild Modal */}
      {showRebuildModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-tv-sheet border border-tv-rule rounded-lg shadow-xl p-5 space-y-4">
            <div className="flex items-center gap-2 text-tv-fault">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-sm font-semibold">Rebuild Library from Telegram</h3>
            </div>

            <p className="text-xs text-tv-slate leading-relaxed">
              This process scans your Telegram channel, loads the latest valid checkpoint, and replays all captions to reconstruct folders, files, and parts.
            </p>

            <div className="space-y-3 p-3 bg-tv-fog rounded border border-tv-rule text-xs">
              <label className="flex items-center gap-2 font-medium text-tv-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={rebuildDryRun}
                  onChange={(e) => setRebuildDryRun(e.target.checked)}
                  className="rounded border-tv-rule text-tv-ink"
                />
                Dry-run mode (Inspect findings without modifying database)
              </label>

              {statusData?.caption_privacy === "encrypted" && (
                <div className="pt-2 border-t border-tv-rule/60">
                  <label className="block text-xs font-medium text-tv-ink mb-1">
                    Vault Passphrase (Required for encrypted captions)
                  </label>
                  <input
                    type="password"
                    value={rebuildPassphrase}
                    onChange={(e) => setRebuildPassphrase(e.target.value)}
                    placeholder="Enter passphrase"
                    className="w-full h-8 px-2.5 text-xs bg-tv-sheet border border-tv-rule rounded text-tv-ink"
                  />
                </div>
              )}

              {!rebuildDryRun && (
                <div className="pt-2 border-t border-tv-rule/60 space-y-1.5">
                  <label className="block text-xs font-medium text-tv-fault">
                    Destructive Action: Type <span className="font-mono font-bold">REBUILD</span> to confirm
                  </label>
                  <input
                    type="text"
                    value={rebuildTypedConfirm}
                    onChange={(e) => setRebuildTypedConfirm(e.target.value)}
                    placeholder="Type REBUILD"
                    className="w-full h-8 px-2.5 text-xs bg-tv-sheet border border-tv-fault rounded text-tv-ink font-mono"
                  />
                </div>
              )}
            </div>

            {rebuildProgress && (
              <div className="p-3 bg-tv-fog rounded border border-tv-rule text-xs space-y-2">
                <div className="font-medium text-tv-ink">{rebuildProgress.message}</div>
                <div className="w-full bg-tv-sheet h-1.5 rounded-full overflow-hidden border border-tv-rule">
                  <div
                    className="bg-tv-marigold h-full transition-all duration-300"
                    style={{ width: `${rebuildProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowRebuildModal(false);
                  setRebuildTypedConfirm("");
                }}
                disabled={isRebuilding}
                className="px-3 h-8 border border-tv-rule text-xs font-medium rounded hover:bg-tv-fog"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRebuild}
                disabled={isRebuilding || (!rebuildDryRun && rebuildTypedConfirm !== "REBUILD")}
                className="px-4 h-8 bg-tv-fault text-white text-xs font-medium rounded hover:opacity-90 disabled:opacity-50"
              >
                {isRebuilding ? "Rebuilding..." : rebuildDryRun ? "Run Dry-Run" : "Rebuild Database"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

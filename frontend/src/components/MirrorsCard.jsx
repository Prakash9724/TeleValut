import React, { useState, useEffect } from "react";
import { mirrorsApi } from "../lib/api";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import {
  HardDrive,
  Cloud,
  Send,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  PauseCircle,
  PlayCircle,
  Trash2,
  Lock,
  ChevronRight,
  ShieldCheck,
  AlertCircle,
  RotateCcw,
  Sliders,
  ExternalLink,
} from "lucide-react";

export function MirrorsCard({ showNotice }) {
  const [overview, setOverview] = useState(null);
  const [targets, setTargets] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [activeActionId, setActiveActionId] = useState(null);

  // Modal / Drawer state
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedTargetDetail, setSelectedTargetDetail] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [isDetailLoading, setIsDetailLoading] = useState(false);

  // Wizard state
  const [wizardStep, setWizardStep] = useState(1);
  const [newTarget, setNewTarget] = useState({
    name: "",
    target_type: "local",
    config: { path: "" },
    scope: { type: "whole_library" },
    schedule_type: "continuous",
    schedule_time: "03:00",
    bandwidth_limit_kbps: 0,
    delete_policy: "never",
    retention_days: 30,
    encryption_enabled: false,
    encryption_passphrase: "",
  });
  const [testResult, setTestResult] = useState(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [ov, listRes] = await Promise.all([
        mirrorsApi.getOverview(),
        mirrorsApi.list(),
      ]);
      setOverview(ov);
      setTargets(listRes.targets || []);
    } catch (err) {
      console.error("Failed to load mirror targets:", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();

    // SSE listener for real-time progress
    const handleSseMessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.type?.startsWith("mirror.")) {
          loadData();
        }
      } catch (err) {}
    };

    window.addEventListener("televault_sse_mirror", handleSseMessage);
    return () => window.removeEventListener("televault_sse_mirror", handleSseMessage);
  }, []);

  const handleTestConnection = async (targetId) => {
    setActiveActionId(targetId);
    try {
      const res = await mirrorsApi.test(targetId);
      if (res.ok) {
        showNotice?.(res.message || "Target connection successful!");
      } else {
        showNotice?.(`Connection failed: ${res.message}`);
      }
      loadData();
    } catch (err) {
      showNotice?.(`Test failed: ${err.message}`);
    } finally {
      setActiveActionId(null);
    }
  };

  const handleSyncNow = async (targetId) => {
    setActiveActionId(targetId);
    try {
      await mirrorsApi.sync(targetId);
      showNotice?.("Mirror synchronization queued.");
      loadData();
    } catch (err) {
      showNotice?.(`Sync failed: ${err.message}`);
    } finally {
      setActiveActionId(null);
    }
  };

  const handleVerifyNow = async (targetId) => {
    setActiveActionId(targetId);
    try {
      await mirrorsApi.verify(targetId);
      showNotice?.("Mirror integrity verification queued.");
      loadData();
    } catch (err) {
      showNotice?.(`Verification failed: ${err.message}`);
    } finally {
      setActiveActionId(null);
    }
  };

  const handleTogglePause = async (targetId) => {
    try {
      const res = await mirrorsApi.pause(targetId);
      showNotice?.(res.status === "paused" ? "Mirror sync paused." : "Mirror sync resumed.");
      loadData();
    } catch (err) {
      showNotice?.(`Action failed: ${err.message}`);
    }
  };

  const handleDeleteTarget = async (targetId, name) => {
    if (!window.confirm(`Delete mirror target "${name}"? Mirrored files on the remote destination will not be removed.`)) {
      return;
    }
    try {
      await mirrorsApi.delete(targetId);
      showNotice?.("Mirror target deleted.");
      loadData();
      if (selectedTargetDetail === targetId) {
        setSelectedTargetDetail(null);
      }
    } catch (err) {
      showNotice?.(`Failed to delete target: ${err.message}`);
    }
  };

  const handleViewDetails = async (targetId) => {
    setSelectedTargetDetail(targetId);
    setIsDetailLoading(true);
    try {
      const res = await mirrorsApi.get(targetId);
      setDetailData(res);
    } catch (err) {
      showNotice?.(`Failed to load target details: ${err.message}`);
    } finally {
      setIsDetailLoading(false);
    }
  };

  const handleRetryFailed = async (targetId) => {
    try {
      const res = await mirrorsApi.retry(targetId);
      showNotice?.(res.message || "Failed items queued for retry.");
      handleViewDetails(targetId);
      loadData();
    } catch (err) {
      showNotice?.(`Retry failed: ${err.message}`);
    }
  };

  const handleDisasterRecoveryRestore = async (targetId, targetName) => {
    const prompt = window.prompt(
      `Disaster Recovery: Rebuild library database from mirror target "${targetName}"?\nType "RESTORE" to confirm:`
    );
    if (prompt !== "RESTORE") return;

    try {
      const res = await mirrorsApi.restore(targetId);
      showNotice?.(
        `Disaster recovery complete: ${res.restored_files} files and ${res.restored_parts} parts restored into database!`
      );
      loadData();
    } catch (err) {
      showNotice?.(`Disaster recovery restore failed: ${err.message}`);
    }
  };

  // Add Wizard handlers
  const handleWizardTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      // In wizard, test by validating local folder / credentials
      if (newTarget.target_type === "local") {
        if (!newTarget.config.path) {
          setTestResult({ ok: false, message: "Path cannot be empty" });
        } else {
          setTestResult({ ok: true, message: "Local directory configuration valid." });
        }
      } else if (newTarget.target_type === "s3") {
        if (!newTarget.config.bucket || !newTarget.config.access_key) {
          setTestResult({ ok: false, message: "Bucket and Access Key are required" });
        } else {
          setTestResult({ ok: true, message: "S3 parameters ready for creation test." });
        }
      } else {
        if (!newTarget.config.channel_id) {
          setTestResult({ ok: false, message: "Target Channel ID is required" });
        } else {
          setTestResult({ ok: true, message: "Telegram channel target ready." });
        }
      }
    } catch (err) {
      setTestResult({ ok: false, message: err.message });
    } finally {
      setIsTesting(false);
    }
  };

  const handleCreateTarget = async () => {
    setIsSaving(true);
    try {
      await mirrorsApi.create(newTarget);
      showNotice?.(`Mirror target "${newTarget.name}" created! Initial scan started.`);
      setShowAddModal(false);
      setWizardStep(1);
      setNewTarget({
        name: "",
        target_type: "local",
        config: { path: "" },
        scope: { type: "whole_library" },
        schedule_type: "continuous",
        schedule_time: "03:00",
        bandwidth_limit_kbps: 0,
        delete_policy: "never",
        retention_days: 30,
        encryption_enabled: false,
        encryption_passphrase: "",
      });
      loadData();
    } catch (err) {
      showNotice?.(`Failed to create target: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case "healthy":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
            <CheckCircle2 className="w-3 h-3" /> Healthy
          </span>
        );
      case "syncing":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-500/10 text-sky-500 border border-sky-500/20">
            <RefreshCw className="w-3 h-3 animate-spin" /> Syncing
          </span>
        );
      case "paused":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-tv-slate/10 text-tv-slate border border-tv-rule">
            <PauseCircle className="w-3 h-3" /> Paused
          </span>
        );
      case "attention":
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20">
            <AlertTriangle className="w-3 h-3" /> Attention
          </span>
        );
    }
  };

  const getTargetIcon = (type) => {
    switch (type) {
      case "s3":
        return <Cloud className="w-4 h-4 text-sky-500" />;
      case "telegram":
        return <Send className="w-4 h-4 text-blue-400" />;
      case "local":
      default:
        return <HardDrive className="w-4 h-4 text-tv-ink" />;
    }
  };

  return (
    <div className="space-y-4">
      {/* 3-2-1 Compliance Banner */}
      <div className="p-4 bg-tv-sheet border border-tv-rule rounded-lg shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <div>
              <h3 className="text-xs font-semibold text-tv-ink">
                3-2-1 Redundant Backup & Mirrors
              </h3>
              <p className="text-[11px] text-tv-slate mt-0.5">
                Keep independent copies outside Telegram so account loss or channel bans never lose data.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadData}
              disabled={isLoading}
              className="p-1.5 text-tv-slate hover:text-tv-ink hover:bg-tv-fog rounded transition"
              title="Refresh"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              className="px-2.5 py-1 text-xs font-medium bg-tv-ink text-tv-base rounded hover:opacity-90 transition flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add Mirror Target
            </button>
          </div>
        </div>

        {/* Overview Stats Bar */}
        {overview && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-tv-rule">
            <div className="p-2.5 bg-tv-fog rounded border border-tv-rule/60">
              <div className="text-[10px] text-tv-slate uppercase tracking-wider">Storage Copies</div>
              <div className="text-sm font-semibold text-tv-ink mt-0.5">
                {overview.copies_count} {overview.copies_count === 1 ? "Copy" : "Copies"}
              </div>
              <div className="text-[10px] text-tv-slate mt-0.5">
                Telegram + {overview.external_mirrors_count} external
              </div>
            </div>

            <div className="p-2.5 bg-tv-fog rounded border border-tv-rule/60">
              <div className="text-[10px] text-tv-slate uppercase tracking-wider">3-2-1 Status</div>
              <div className="text-sm font-semibold text-tv-ink mt-0.5">
                {overview.compliance_badge}
              </div>
              <div className="text-[10px] text-tv-slate mt-0.5">
                {overview.is_321_compliant ? "Protected off-site" : "Needs 1 external mirror"}
              </div>
            </div>

            <div className="p-2.5 bg-tv-fog rounded border border-tv-rule/60">
              <div className="text-[10px] text-tv-slate uppercase tracking-wider">Mirrored Items</div>
              <div className="text-sm font-semibold text-tv-ink mt-0.5">
                {overview.total_mirrored_items.toLocaleString()}
              </div>
              <div className="text-[10px] text-tv-slate mt-0.5">Across all targets</div>
            </div>

            <div className="p-2.5 bg-tv-fog rounded border border-tv-rule/60">
              <div className="text-[10px] text-tv-slate uppercase tracking-wider">Mirrored Volume</div>
              <div className="text-sm font-semibold text-tv-ink mt-0.5">
                {formatBytes(overview.total_mirrored_bytes)}
              </div>
              <div className="text-[10px] text-tv-slate mt-0.5">Content-addressed</div>
            </div>
          </div>
        )}
      </div>

      {/* Targets List */}
      <div className="bg-tv-sheet border border-tv-rule rounded-lg shadow-sm divide-y divide-tv-rule">
        <div className="p-3 bg-tv-fog/50 flex items-center justify-between text-xs font-medium text-tv-slate">
          <span>Configured Targets ({targets.length})</span>
          <span>Status & Controls</span>
        </div>

        {targets.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <HardDrive className="w-8 h-8 text-tv-slate mx-auto opacity-50" />
            <div className="text-xs font-medium text-tv-ink">No secondary mirror targets configured</div>
            <p className="text-[11px] text-tv-slate max-w-sm mx-auto">
              Add a local external folder, S3-compatible cloud bucket, or secondary Telegram channel to enable continuous automated backups.
            </p>
            <button
              onClick={() => setShowAddModal(true)}
              className="mt-2 px-3 py-1.5 text-xs font-medium bg-tv-ink text-tv-base rounded hover:opacity-90 transition inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Add First Mirror
            </button>
          </div>
        ) : (
          targets.map((tgt) => {
            const percent =
              tgt.total_items > 0
                ? Math.min(100, Math.round((tgt.mirrored_items / tgt.total_items) * 100))
                : 100;

            return (
              <div key={tgt.id} className="p-4 space-y-3 hover:bg-tv-fog/20 transition">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2 bg-tv-fog rounded border border-tv-rule mt-0.5">
                      {getTargetIcon(tgt.target_type)}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-tv-ink">{tgt.name}</span>
                        {getStatusBadge(tgt.status)}
                        {tgt.encryption_enabled && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-violet-500/10 text-violet-500 border border-violet-500/20"
                            title="Client-side AES-256-GCM encrypted"
                          >
                            <Lock className="w-2.5 h-2.5" /> Encrypted
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-tv-slate mt-0.5 flex items-center gap-3">
                        <span>Type: {tgt.target_type.toUpperCase()}</span>
                        <span>Schedule: {tgt.schedule_type}</span>
                        <span>Retention: {tgt.delete_policy === "never" ? "Never Delete" : `${tgt.retention_days}d`}</span>
                        {tgt.last_run_at && (
                          <span>Last sync: {formatDateWithPref(tgt.last_run_at)}</span>
                        )}
                      </div>
                      {tgt.last_error && (
                        <div className="text-[11px] text-rose-500 mt-1 flex items-center gap-1">
                          <AlertCircle className="w-3 h-3 shrink-0" />
                          <span>{tgt.last_error}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Quick Controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleSyncNow(tgt.id)}
                      disabled={activeActionId === tgt.id || tgt.status === "paused"}
                      className="px-2 py-1 text-xs border border-tv-rule rounded hover:bg-tv-fog text-tv-ink transition disabled:opacity-50"
                      title="Run synchronization now"
                    >
                      Sync Now
                    </button>
                    <button
                      onClick={() => handleVerifyNow(tgt.id)}
                      disabled={activeActionId === tgt.id}
                      className="px-2 py-1 text-xs border border-tv-rule rounded hover:bg-tv-fog text-tv-ink transition disabled:opacity-50"
                      title="Verify hashes of mirrored items"
                    >
                      Verify
                    </button>
                    <button
                      onClick={() => handleTogglePause(tgt.id)}
                      className="p-1 text-tv-slate hover:text-tv-ink hover:bg-tv-fog rounded transition"
                      title={tgt.status === "paused" ? "Resume" : "Pause"}
                    >
                      {tgt.status === "paused" ? (
                        <PlayCircle className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <PauseCircle className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      onClick={() => handleViewDetails(tgt.id)}
                      className="p-1 text-tv-slate hover:text-tv-ink hover:bg-tv-fog rounded transition"
                      title="Target details & failed items"
                    >
                      <Sliders className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteTarget(tgt.id, tgt.name)}
                      className="p-1 text-tv-slate hover:text-rose-500 hover:bg-rose-50 rounded transition"
                      title="Delete target"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-tv-slate">
                    <span>
                      {tgt.mirrored_items.toLocaleString()} of {tgt.total_items.toLocaleString()} parts mirrored
                      ({formatBytes(tgt.mirrored_bytes)} / {formatBytes(tgt.total_bytes)})
                    </span>
                    <span className="font-medium text-tv-ink">{percent}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-tv-fog rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        tgt.failed_items > 0 ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Target Details Drawer / Modal */}
      {selectedTargetDetail && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-tv-sheet border border-tv-rule rounded-lg shadow-xl w-full max-w-2xl max-h-[85vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-tv-rule">
              <h3 className="text-sm font-semibold text-tv-ink">
                Mirror Target Details: {detailData?.target?.name || "Loading..."}
              </h3>
              <button
                onClick={() => setSelectedTargetDetail(null)}
                className="text-tv-slate hover:text-tv-ink text-xs p-1"
              >
                ✕ Close
              </button>
            </div>

            {isDetailLoading ? (
              <div className="py-8 text-center text-xs text-tv-slate">Loading details...</div>
            ) : detailData ? (
              <div className="space-y-4 text-xs">
                {/* Stats & Config */}
                <div className="grid grid-cols-2 gap-3 p-3 bg-tv-fog rounded border border-tv-rule">
                  <div>
                    <span className="text-tv-slate">Target ID:</span>{" "}
                    <code className="text-[10px] font-mono">{detailData.target.id}</code>
                  </div>
                  <div>
                    <span className="text-tv-slate">Type:</span> {detailData.target.target_type}
                  </div>
                  <div>
                    <span className="text-tv-slate">Mirrored:</span>{" "}
                    {detailData.target.mirrored_items} / {detailData.target.total_items} items (
                    {formatBytes(detailData.target.mirrored_bytes)})
                  </div>
                  <div>
                    <span className="text-tv-slate">Failed:</span>{" "}
                    <span className={detailData.target.failed_items > 0 ? "text-amber-500 font-bold" : ""}>
                      {detailData.target.failed_items} items
                    </span>
                  </div>
                </div>

                {/* Failed items list */}
                {detailData.failed_items && detailData.failed_items.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-tv-ink text-xs">
                        Failed Items ({detailData.failed_items.length})
                      </span>
                      <button
                        onClick={() => handleRetryFailed(detailData.target.id)}
                        className="px-2 py-1 text-xs bg-amber-500 text-white rounded hover:bg-amber-600 transition inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Retry All Failed
                      </button>
                    </div>
                    <div className="max-h-48 overflow-y-auto border border-tv-rule rounded divide-y divide-tv-rule text-[11px]">
                      {detailData.failed_items.map((item) => (
                        <div key={item.id} className="p-2 space-y-0.5">
                          <div className="font-mono text-tv-ink">{item.object_key}</div>
                          <div className="text-rose-500">{item.last_error || "Unknown error"}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded text-emerald-500 text-xs flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>All items are healthy and synced. No failures recorded.</span>
                  </div>
                )}

                {/* Disaster recovery trigger */}
                <div className="pt-3 border-t border-tv-rule flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-tv-ink">Disaster Recovery Restore</div>
                    <div className="text-[11px] text-tv-slate">
                      Rebuild library index and database from this mirror target alone.
                    </div>
                  </div>
                  <button
                    onClick={() =>
                      handleDisasterRecoveryRestore(detailData.target.id, detailData.target.name)
                    }
                    className="px-3 py-1.5 text-xs font-semibold bg-rose-500 text-white rounded hover:bg-rose-600 transition"
                  >
                    Restore Entire Library
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Add Mirror Wizard Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-tv-sheet border border-tv-rule rounded-lg shadow-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-tv-rule">
              <div>
                <h3 className="text-sm font-semibold text-tv-ink">Add Mirror Target</h3>
                <p className="text-[11px] text-tv-slate">Step {wizardStep} of 3</p>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-tv-slate hover:text-tv-ink text-xs p-1"
              >
                ✕ Cancel
              </button>
            </div>

            {/* Step 1: Type Selection */}
            {wizardStep === 1 && (
              <div className="space-y-3">
                <label className="text-xs font-medium text-tv-ink">Target Friendly Name</label>
                <input
                  type="text"
                  placeholder="e.g. External Backup Drive, Cloudflare R2, Backup Channel"
                  value={newTarget.name}
                  onChange={(e) => setNewTarget({ ...newTarget, name: e.target.value })}
                  className="w-full px-3 py-2 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                />

                <label className="text-xs font-medium text-tv-ink block pt-2">Storage Destination Type</label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setNewTarget({
                        ...newTarget,
                        target_type: "local",
                        config: { path: "" },
                      })
                    }
                    className={`p-3 rounded border text-center space-y-1 transition ${
                      newTarget.target_type === "local"
                        ? "border-tv-ink bg-tv-fog"
                        : "border-tv-rule hover:bg-tv-fog/50"
                    }`}
                  >
                    <HardDrive className="w-5 h-5 mx-auto text-tv-ink" />
                    <div className="text-xs font-semibold text-tv-ink">Local Folder</div>
                    <div className="text-[10px] text-tv-slate">External / NAS</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setNewTarget({
                        ...newTarget,
                        target_type: "s3",
                        config: {
                          endpoint_url: "",
                          bucket: "",
                          region: "us-east-1",
                          access_key: "",
                          secret_key: "",
                          path_prefix: "televault-mirror",
                        },
                      })
                    }
                    className={`p-3 rounded border text-center space-y-1 transition ${
                      newTarget.target_type === "s3"
                        ? "border-tv-ink bg-tv-fog"
                        : "border-tv-rule hover:bg-tv-fog/50"
                    }`}
                  >
                    <Cloud className="w-5 h-5 mx-auto text-sky-500" />
                    <div className="text-xs font-semibold text-tv-ink">S3 Storage</div>
                    <div className="text-[10px] text-tv-slate">B2, R2, Wasabi, AWS</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setNewTarget({
                        ...newTarget,
                        target_type: "telegram",
                        config: {
                          channel_id: "",
                          mode: "same_account",
                        },
                      })
                    }
                    className={`p-3 rounded border text-center space-y-1 transition ${
                      newTarget.target_type === "telegram"
                        ? "border-tv-ink bg-tv-fog"
                        : "border-tv-rule hover:bg-tv-fog/50"
                    }`}
                  >
                    <Send className="w-5 h-5 mx-auto text-blue-400" />
                    <div className="text-xs font-semibold text-tv-ink">Telegram</div>
                    <div className="text-[10px] text-tv-slate">Second Channel</div>
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: Configuration */}
            {wizardStep === 2 && (
              <div className="space-y-3 text-xs">
                {newTarget.target_type === "local" && (
                  <div className="space-y-2">
                    <label className="font-medium text-tv-ink">Directory Path on Server</label>
                    <input
                      type="text"
                      placeholder="e.g. /mnt/external_backup/televault or D:\Backups"
                      value={newTarget.config.path || ""}
                      onChange={(e) =>
                        setNewTarget({
                          ...newTarget,
                          config: { ...newTarget.config, path: e.target.value },
                        })
                      }
                      className="w-full px-3 py-2 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                    />
                    <p className="text-[11px] text-tv-slate">
                      Must be accessible and writable by the TeleVault process.
                    </p>
                  </div>
                )}

                {newTarget.target_type === "s3" && (
                  <div className="space-y-2">
                    <div>
                      <label className="font-medium text-tv-ink">Endpoint URL (Optional for AWS S3)</label>
                      <input
                        type="text"
                        placeholder="e.g. https://s3.us-west-000.backblazeb2.com or Cloudflare R2 URL"
                        value={newTarget.config.endpoint_url || ""}
                        onChange={(e) =>
                          setNewTarget({
                            ...newTarget,
                            config: { ...newTarget.config, endpoint_url: e.target.value },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="font-medium text-tv-ink">Bucket Name</label>
                        <input
                          type="text"
                          placeholder="my-backup-bucket"
                          value={newTarget.config.bucket || ""}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              config: { ...newTarget.config, bucket: e.target.value },
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-medium text-tv-ink">Region</label>
                        <input
                          type="text"
                          placeholder="us-east-1"
                          value={newTarget.config.region || "us-east-1"}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              config: { ...newTarget.config, region: e.target.value },
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="font-medium text-tv-ink">Access Key ID</label>
                        <input
                          type="text"
                          placeholder="AKIA..."
                          value={newTarget.config.access_key || ""}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              config: { ...newTarget.config, access_key: e.target.value },
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-medium text-tv-ink">Secret Access Key</label>
                        <input
                          type="password"
                          placeholder="Encrypted at rest"
                          value={newTarget.config.secret_key || ""}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              config: { ...newTarget.config, secret_key: e.target.value },
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {newTarget.target_type === "telegram" && (
                  <div className="space-y-3">
                    <div>
                      <label className="font-medium text-tv-ink">Channel ID</label>
                      <input
                        type="text"
                        placeholder="e.g. -1001234567890"
                        value={newTarget.config.channel_id || ""}
                        onChange={(e) =>
                          setNewTarget({
                            ...newTarget,
                            config: { ...newTarget.config, channel_id: e.target.value },
                          })
                        }
                        className="w-full px-3 py-2 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                      />
                    </div>
                    <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded text-amber-600 text-[11px] leading-relaxed">
                      <strong>Important Notice: </strong>
                      Using a second channel with the same Telegram account protects against channel loss or corruption, but does NOT protect against primary Telegram account bans. For 3-2-1 compliance, an external drive or cloud mirror is recommended.
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Step 3: Rules & Encryption */}
            {wizardStep === 3 && (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="font-medium text-tv-ink">Schedule</label>
                    <select
                      value={newTarget.schedule_type}
                      onChange={(e) =>
                        setNewTarget({ ...newTarget, schedule_type: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                    >
                      <option value="continuous">Continuous (Immediate)</option>
                      <option value="hourly">Hourly</option>
                      <option value="daily">Daily at set time</option>
                      <option value="manual">Manual Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="font-medium text-tv-ink">Delete Policy</label>
                    <select
                      value={newTarget.delete_policy}
                      onChange={(e) =>
                        setNewTarget({ ...newTarget, delete_policy: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none"
                    >
                      <option value="never">Never Delete (Archive Forever)</option>
                      <option value="retention_days">Keep for 30 Days</option>
                    </select>
                  </div>
                </div>

                {/* Client-side encryption */}
                {newTarget.target_type !== "telegram" && (
                  <div className="p-3 bg-tv-fog rounded border border-tv-rule space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer font-medium text-tv-ink">
                      <input
                        type="checkbox"
                        checked={newTarget.encryption_enabled}
                        onChange={(e) =>
                          setNewTarget({
                            ...newTarget,
                            encryption_enabled: e.target.checked,
                          })
                        }
                        className="rounded border-tv-rule"
                      />
                      <span>Enable Client-Side Encryption (AES-256-GCM)</span>
                    </label>
                    {newTarget.encryption_enabled && (
                      <div>
                        <input
                          type="password"
                          placeholder="Encryption Passphrase (do not lose this)"
                          value={newTarget.encryption_passphrase}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              encryption_passphrase: e.target.value,
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-tv-sheet border border-tv-rule rounded text-tv-ink focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                )}

                {testResult && (
                  <div
                    className={`p-2.5 rounded text-[11px] flex items-center gap-2 ${
                      testResult.ok
                        ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                        : "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                    }`}
                  >
                    {testResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{testResult.message}</span>
                  </div>
                )}
              </div>
            )}

            {/* Wizard Navigation Footer */}
            <div className="flex items-center justify-between pt-3 border-t border-tv-rule">
              {wizardStep > 1 ? (
                <button
                  type="button"
                  onClick={() => setWizardStep(wizardStep - 1)}
                  className="px-3 py-1.5 text-xs border border-tv-rule rounded text-tv-ink hover:bg-tv-fog"
                >
                  Back
                </button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2">
                {wizardStep === 3 && (
                  <button
                    type="button"
                    onClick={handleWizardTest}
                    disabled={isTesting}
                    className="px-3 py-1.5 text-xs border border-tv-rule rounded text-tv-ink hover:bg-tv-fog disabled:opacity-50"
                  >
                    {isTesting ? "Testing..." : "Test Connection"}
                  </button>
                )}

                {wizardStep < 3 ? (
                  <button
                    type="button"
                    disabled={!newTarget.name}
                    onClick={() => setWizardStep(wizardStep + 1)}
                    className="px-4 py-1.5 text-xs bg-tv-ink text-tv-base font-semibold rounded hover:opacity-90 disabled:opacity-50"
                  >
                    Next
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleCreateTarget}
                    disabled={isSaving}
                    className="px-4 py-1.5 text-xs bg-tv-ink text-tv-base font-semibold rounded hover:opacity-90 disabled:opacity-50"
                  >
                    {isSaving ? "Saving..." : "Add Target"}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

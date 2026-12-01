import React, { useState, useEffect, useRef } from "react";
import { integrityApi, driveApi } from "../lib/api";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import { preferencesStore } from "../lib/preferences";
import {
  ShieldCheck,
  ShieldAlert,
  Clock,
  RefreshCw,
  AlertTriangle,
  Play,
  Pause,
  Sliders,
  CheckCircle2,
  XCircle,
  FileQuestion,
  Upload,
  Trash2,
  ChevronDown,
  ChevronUp,
  History,
  HardDrive,
  Info,
} from "lucide-react";

export function FileHealthCard({ showNotice }) {
  const [statusData, setStatusData] = useState(null);
  const [problems, setProblems] = useState([]);
  const [history, setHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isActionPending, setIsActionPending] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [activeProgress, setActiveProgress] = useState(null);

  // Settings form state
  const [budgetGb, setBudgetGb] = useState(5.0);
  const [windowStart, setWindowStart] = useState("01:00");
  const [windowEnd, setWindowEnd] = useState("06:00");
  const [integrityEnabled, setIntegrityEnabled] = useState(true);

  // Per-file re-upload file inputs
  const fileInputRefs = useRef({});

  const loadAll = async () => {
    try {
      const [statusRes, problemsRes] = await Promise.all([
        integrityApi.getStatus(),
        integrityApi.getProblems(),
      ]);
      setStatusData(statusRes);
      setProblems(problemsRes.problems || []);
      if (statusRes.settings) {
        setBudgetGb(statusRes.settings.daily_budget_gb || 5.0);
        setWindowStart(statusRes.settings.window_start || "01:00");
        setWindowEnd(statusRes.settings.window_end || "06:00");
        setIntegrityEnabled(statusRes.settings.enabled !== false);
      }
    } catch {
      // offline or pending backend
    } finally {
      setIsLoading(false);
    }
  };

  const loadHistory = async () => {
    try {
      const res = await integrityApi.getHistory(20);
      setHistory(res.history || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadAll();
    const interval = setInterval(loadAll, 12000);
    return () => clearInterval(interval);
  }, []);

  // Listen to SSE integrity events
  useEffect(() => {
    const handleProgress = (e) => {
      try {
        const data = JSON.parse(e.data);
        setActiveProgress(data);
        if (data.progress === data.total) {
          setTimeout(() => setActiveProgress(null), 3000);
          loadAll();
        }
      } catch {
        // ignore
      }
    };

    const handleProblem = () => {
      loadAll();
    };

    const handleResolved = () => {
      loadAll();
    };

    window.addEventListener("sse:integrity.progress", handleProgress);
    window.addEventListener("sse:integrity.problem", handleProblem);
    window.addEventListener("sse:integrity.resolved", handleResolved);

    return () => {
      window.removeEventListener("sse:integrity.progress", handleProgress);
      window.removeEventListener("sse:integrity.problem", handleProblem);
      window.removeEventListener("sse:integrity.resolved", handleResolved);
    };
  }, []);

  // Run Now
  const handleRunNow = async (checkType = "all") => {
    setIsActionPending(true);
    try {
      const res = await integrityApi.runCheck(checkType, true);
      showNotice?.(res.message || `Started ${checkType} integrity check.`);
      await loadAll();
    } catch (err) {
      showNotice?.(`Failed to start check: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  // Pause
  const handlePause = async () => {
    setIsActionPending(true);
    try {
      const res = await integrityApi.pause();
      setActiveProgress(null);
      showNotice?.(res.message || "Integrity checking paused.");
      await loadAll();
    } catch (err) {
      showNotice?.(`Failed to pause: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  // Save Settings
  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setIsActionPending(true);
    try {
      await integrityApi.updateSettings({
        enabled: integrityEnabled,
        daily_budget_gb: parseFloat(budgetGb),
        window_start: windowStart,
        window_end: windowEnd,
      });
      showNotice?.("Integrity check settings saved.");
      setShowSettingsDrawer(false);
      await loadAll();
    } catch (err) {
      showNotice?.(`Failed to save settings: ${err.message}`);
    } finally {
      setIsActionPending(false);
    }
  };

  // Recheck file
  const handleRecheckFile = async (fileId) => {
    try {
      await integrityApi.recheckFile(fileId);
      showNotice?.("Recheck queued for file.");
      await loadAll();
    } catch (err) {
      showNotice?.(`Recheck failed: ${err.message}`);
    }
  };

  // Mark as lost
  const handleMarkLost = async (fileId) => {
    try {
      await integrityApi.markLost(fileId);
      showNotice?.("File marked as lost.");
      await loadAll();
    } catch (err) {
      showNotice?.(`Action failed: ${err.message}`);
    }
  };

  // Remove from index
  const handleRemoveFile = async (fileId) => {
    if (!confirm("Are you sure you want to remove this file from your index?")) return;
    try {
      await integrityApi.removeFile(fileId);
      showNotice?.("File removed from index.");
      await loadAll();
    } catch (err) {
      showNotice?.(`Removal failed: ${err.message}`);
    }
  };

  // Repair from mirror
  const handleRepairMirror = async (fileId) => {
    try {
      await integrityApi.repairFile(fileId);
      showNotice?.("Repair initiated.");
      await loadAll();
    } catch (err) {
      showNotice?.(err.message);
    }
  };

  // Healing Re-upload
  const handleReuploadFile = async (fileId, fileObj) => {
    if (!fileObj) return;
    showNotice?.(`Uploading ${fileObj.name} to heal record...`);
    try {
      const form = new FormData();
      form.append("file", fileObj);
      await driveApi.uploadFile(form);
      showNotice?.(`Successfully re-uploaded and healed ${fileObj.name}!`);
      await loadAll();
    } catch (err) {
      showNotice?.(`Healing upload failed: ${err.message}`);
    }
  };

  if (isLoading && !statusData) {
    return (
      <div className="p-6 bg-tv-sheet border border-tv-rule rounded text-xs text-tv-slate flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-tv-ink" />
        Checking file health status...
      </div>
    );
  }

  const status = statusData?.status || "Healthy";
  const coveragePercent = statusData?.coverage_percent ?? 100.0;
  const problemsCount = statusData?.problems_count ?? problems.length;
  const totalFiles = statusData?.total_files ?? 0;
  const verifiedFiles90d = statusData?.verified_files_90d ?? 0;
  const bytesCheckedTodayMb = statusData?.bytes_checked_today_mb ?? 0;
  const dailyBudgetGb = statusData?.daily_budget_gb ?? 5.0;
  const budgetPercent = Math.min(100, Math.round(((bytesCheckedTodayMb * 1024 * 1024) / (dailyBudgetGb * 1024 * 1024 * 1024)) * 100));

  // Status badge styles
  const badgeColors = {
    Healthy: "bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-400 dark:border-emerald-500/40",
    Checking: "bg-sky-500/10 text-sky-700 border-sky-500/30 dark:text-sky-400 dark:border-sky-500/40",
    Attention: "bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-400 dark:border-amber-500/40",
  };

  return (
    <div className="bg-tv-sheet border border-tv-rule rounded divide-y divide-tv-rule text-xs">
      {/* Top Header Card */}
      <div className="p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-tv-fog flex items-center justify-center shrink-0 border border-tv-rule">
              {status === "Attention" ? (
                <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-tv-ink">Continuous File Integrity</h3>
                <span className={`px-2 py-0.5 text-[11px] font-semibold border rounded-full ${badgeColors[status] || badgeColors.Healthy}`}>
                  {status} &bull; {coveragePercent}%
                </span>
              </div>
              <p className="text-[11px] text-tv-slate mt-0.5">
                {verifiedFiles90d} of {totalFiles} files verified in the last 90 days. {problemsCount} {problemsCount === 1 ? "problem" : "problems"}.
              </p>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2 shrink-0">
            {activeProgress ? (
              <button
                type="button"
                onClick={handlePause}
                disabled={isActionPending}
                className="h-8 px-3 inline-flex items-center gap-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 rounded font-medium transition-colors"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause
              </button>
            ) : (
              <div className="inline-flex rounded border border-tv-rule bg-tv-fog">
                <button
                  type="button"
                  onClick={() => handleRunNow("all")}
                  disabled={isActionPending}
                  className="h-8 px-3 inline-flex items-center gap-1.5 hover:bg-tv-sheet text-tv-ink rounded-l font-medium transition-colors"
                >
                  <Play className="w-3.5 h-3.5 text-tv-ink fill-current" />
                  Run Now
                </button>
                <button
                  type="button"
                  onClick={() => handleRunNow("exists")}
                  title="Run existence check only"
                  disabled={isActionPending}
                  className="h-8 px-2 border-l border-tv-rule hover:bg-tv-sheet text-tv-slate hover:text-tv-ink text-[11px] transition-colors"
                >
                  Exists
                </button>
                <button
                  type="button"
                  onClick={() => handleRunNow("deep")}
                  title="Run deep SHA-256 check"
                  disabled={isActionPending}
                  className="h-8 px-2 border-l border-tv-rule hover:bg-tv-sheet text-tv-slate hover:text-tv-ink text-[11px] rounded-r transition-colors"
                >
                  Deep
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowSettingsDrawer(!showSettingsDrawer)}
              className="h-8 w-8 flex items-center justify-center border border-tv-rule rounded hover:bg-tv-fog text-tv-slate hover:text-tv-ink transition-colors"
              title="Verification settings"
            >
              <Sliders className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Live Progress Bar if running */}
        {activeProgress && (
          <div className="p-3 bg-tv-fog/80 border border-tv-rule rounded space-y-1.5 animate-pulse">
            <div className="flex items-center justify-between text-[11px] font-medium text-tv-ink">
              <span>Checking ({activeProgress.phase || "active"} phase)...</span>
              <span className="tabular-nums">
                {activeProgress.progress} / {activeProgress.total} parts ({Math.round((activeProgress.progress / (activeProgress.total || 1)) * 100)}%)
              </span>
            </div>
            <div className="w-full bg-tv-rule/60 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-tv-ink h-full transition-all duration-300"
                style={{ width: `${Math.round((activeProgress.progress / (activeProgress.total || 1)) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* Coverage Bar with exact metrics */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-tv-slate">
            <span>90-Day Verification Coverage</span>
            <span className="font-semibold text-tv-ink tabular-nums">{coveragePercent}%</span>
          </div>
          <div className="w-full bg-tv-rule/40 h-2 rounded-full overflow-hidden flex">
            <div
              className="bg-emerald-500 h-full transition-all duration-500"
              style={{ width: `${coveragePercent}%` }}
              title={`Verified: ${coveragePercent}%`}
            />
            {problemsCount > 0 && (
              <div
                className="bg-amber-500 h-full transition-all duration-500"
                style={{ width: `${Math.min(100 - coveragePercent, (problemsCount / (totalFiles || 1)) * 100)}%` }}
                title={`Problems: ${problemsCount}`}
              />
            )}
          </div>
        </div>

        {/* Secondary Metrics Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="p-2.5 bg-tv-fog/50 border border-tv-rule/60 rounded">
            <div className="text-[10px] text-tv-slate uppercase tracking-wider font-semibold">Today's Download</div>
            <div className="text-xs font-semibold text-tv-ink tabular-nums mt-0.5">
              {(bytesCheckedTodayMb / 1024).toFixed(2)} GB of {dailyBudgetGb} GB
            </div>
            <div className="w-full bg-tv-rule/40 h-1 rounded-full mt-1.5 overflow-hidden">
              <div className="bg-sky-500 h-full" style={{ width: `${budgetPercent}%` }} />
            </div>
          </div>

          <div className="p-2.5 bg-tv-fog/50 border border-tv-rule/60 rounded">
            <div className="text-[10px] text-tv-slate uppercase tracking-wider font-semibold">Verification Window</div>
            <div className="text-xs font-semibold text-tv-ink tabular-nums mt-0.5">
              {windowStart === "idle" ? "Idle times only" : `${windowStart} – ${windowEnd} UTC`}
            </div>
            <div className="text-[10px] text-tv-slate mt-0.5">Low-priority background cycle</div>
          </div>

          <div className="p-2.5 bg-tv-fog/50 border border-tv-rule/60 rounded">
            <div className="text-[10px] text-tv-slate uppercase tracking-wider font-semibold">Last Checked</div>
            <div className="text-xs font-semibold text-tv-ink tabular-nums mt-0.5">
              {statusData?.last_run_at ? formatDateWithPref(statusData.last_run_at) : "Pending first run"}
            </div>
            <div className="text-[10px] text-tv-slate mt-0.5">
              Target: every file &le; 7 days
            </div>
          </div>
        </div>
      </div>

      {/* Settings Drawer / Accordion */}
      {showSettingsDrawer && (
        <form onSubmit={handleSaveSettings} className="p-5 bg-tv-fog/30 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-tv-ink uppercase tracking-wider">Integrity Scheduler Settings</h4>
            <label className="flex items-center gap-2 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={integrityEnabled}
                onChange={(e) => setIntegrityEnabled(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-tv-rule text-tv-ink focus:ring-0 cursor-pointer accent-tv-ink"
              />
              <span className="text-tv-ink font-medium">Enable automatic verification</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-tv-slate mb-1">Daily Download Budget (GB)</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="50"
                value={budgetGb}
                onChange={(e) => setBudgetGb(e.target.value)}
                className="w-full h-8 px-2.5 bg-tv-sheet border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink tabular-nums"
              />
              <p className="text-[10px] text-tv-slate mt-1">Deep checks pause automatically when this limit is hit.</p>
            </div>

            <div>
              <label className="block text-tv-slate mb-1">Verification Window (Start / End)</label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="01:00"
                  value={windowStart}
                  onChange={(e) => setWindowStart(e.target.value)}
                  className="w-1/2 h-8 px-2.5 bg-tv-sheet border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink tabular-nums"
                />
                <span className="text-tv-slate">to</span>
                <input
                  type="text"
                  placeholder="06:00"
                  value={windowEnd}
                  onChange={(e) => setWindowEnd(e.target.value)}
                  className="w-1/2 h-8 px-2.5 bg-tv-sheet border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink tabular-nums"
                />
              </div>
              <p className="text-[10px] text-tv-slate mt-1">Local or UTC time window, or type "idle" for any idle time.</p>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowSettingsDrawer(false)}
              className="h-8 px-3 border border-tv-rule rounded text-tv-slate hover:text-tv-ink hover:bg-tv-fog font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isActionPending}
              className="h-8 px-4 bg-tv-ink text-tv-sheet rounded font-medium hover:opacity-90"
            >
              Save Settings
            </button>
          </div>
        </form>
      )}

      {/* Problems Table (If any problem detected) */}
      {problems.length > 0 && (
        <div className="p-5 space-y-3 bg-amber-500/5 dark:bg-amber-500/10">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h4 className="text-xs font-semibold text-tv-ink">
              Attention Required ({problems.length} {problems.length === 1 ? "problem" : "problems"})
            </h4>
          </div>

          <div className="border border-tv-rule rounded overflow-hidden bg-tv-sheet">
            <table className="w-full text-left text-[11px] divide-y divide-tv-rule">
              <thead className="bg-tv-fog/60 text-tv-slate font-medium">
                <tr>
                  <th className="py-2 px-3">File Name</th>
                  <th className="py-2 px-3">Part</th>
                  <th className="py-2 px-3">Issue</th>
                  <th className="py-2 px-3">Retries</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-tv-rule">
                {problems.map((p, idx) => (
                  <tr key={p.part_id || p.file_id || idx} className="hover:bg-tv-fog/30">
                    <td className="py-2 px-3 font-medium text-tv-ink truncate max-w-[180px]" title={p.file_name}>
                      {p.file_name}
                    </td>
                    <td className="py-2 px-3 text-tv-slate">
                      {p.total_parts > 1 ? `Part ${p.part_index}/${p.total_parts}` : "Single"}
                    </td>
                    <td className="py-2 px-3">
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-red-500/10 text-red-600 dark:text-red-400 rounded border border-red-500/20">
                        {p.error_type}
                      </span>
                    </td>
                    <td className="py-2 px-3 tabular-nums text-tv-slate">
                      {p.consecutive_failures}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleRecheckFile(p.file_id)}
                          title="Recheck now"
                          className="p-1 hover:bg-tv-fog rounded text-tv-slate hover:text-tv-ink transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleMarkLost(p.file_id)}
                          title="Mark as lost"
                          className="p-1 hover:bg-tv-fog rounded text-tv-slate hover:text-amber-600 transition-colors"
                        >
                          <FileQuestion className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleRemoveFile(p.file_id)}
                          title="Remove from index"
                          className="p-1 hover:bg-tv-fog rounded text-tv-slate hover:text-red-600 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                        {/* Re-upload healing picker */}
                        <input
                          type="file"
                          className="hidden"
                          ref={(el) => (fileInputRefs.current[p.file_id] = el)}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleReuploadFile(p.file_id, file);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRefs.current[p.file_id]?.click()}
                          title="Re-upload to heal file"
                          className="p-1 hover:bg-tv-fog rounded text-tv-slate hover:text-emerald-600 transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Expandable History Drawer */}
      <div>
        <button
          type="button"
          onClick={() => {
            if (!showHistory) loadHistory();
            setShowHistory(!showHistory);
          }}
          className="w-full p-4 flex items-center justify-between text-tv-slate hover:text-tv-ink hover:bg-tv-fog/30 transition-colors"
        >
          <div className="flex items-center gap-2">
            <History className="w-4 h-4" />
            <span className="font-medium text-tv-ink">Integrity Verification Log</span>
            <span className="text-[11px] text-tv-slate">(last 20 checks)</span>
          </div>
          {showHistory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>

        {showHistory && (
          <div className="p-4 bg-tv-fog/20 border-t border-tv-rule space-y-2">
            {history.length === 0 ? (
              <p className="text-tv-slate text-center py-3">No check history recorded yet.</p>
            ) : (
              <div className="border border-tv-rule rounded overflow-hidden bg-tv-sheet">
                <table className="w-full text-left text-[11px] divide-y divide-tv-rule">
                  <thead className="bg-tv-fog/60 text-tv-slate font-medium">
                    <tr>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3">File</th>
                      <th className="py-2 px-3">Result</th>
                      <th className="py-2 px-3 text-right">Data</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-tv-rule">
                    {history.map((h) => (
                      <tr key={h.id} className="hover:bg-tv-fog/30">
                        <td className="py-2 px-3 text-tv-slate tabular-nums whitespace-nowrap">
                          {h.checked_at ? formatDateWithPref(h.checked_at) : "–"}
                        </td>
                        <td className="py-2 px-3 uppercase text-[10px] font-bold text-tv-slate">
                          {h.check_type}
                        </td>
                        <td className="py-2 px-3 font-medium text-tv-ink truncate max-w-[150px]" title={h.file_name}>
                          {h.file_name}
                        </td>
                        <td className="py-2 px-3">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                              h.result === "ok" || h.result === "baselined"
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20"
                                : "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20"
                            }`}
                          >
                            {h.result}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-tv-slate">
                          {h.bytes_checked > 0 ? formatBytes(h.bytes_checked) : "0 B"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

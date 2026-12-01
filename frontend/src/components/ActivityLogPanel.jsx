import React, { useState, useEffect } from "react";
import { activityApi } from "../lib/api";
import { formatDateWithPref } from "../lib/formatters";
import { preferencesStore } from "../lib/preferences";
import {
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Download,
  Filter,
  AlertOctagon,
  Laptop,
  Clock,
  ChevronDown,
  Check,
} from "lucide-react";

export function ActivityLogPanel({ showNotice }) {
  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [preferences, setPreferences] = useState(preferencesStore.get());

  // Filter state
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [selectedSeverity, setSelectedSeverity] = useState(null);

  // Verification state
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState(null);

  // Suspicious report dialog
  const [suspiciousTarget, setSuspiciousTarget] = useState(null);
  const [isReportingSuspicious, setIsReportingSuspicious] = useState(false);

  useEffect(() => {
    return preferencesStore.subscribe((next) => setPreferences(next));
  }, []);

  const loadLogs = async (isInitial = true, cursor = null) => {
    if (isInitial) setIsLoading(true);
    else setIsLoadingMore(true);

    try {
      const res = await activityApi.list({
        group: selectedGroup || undefined,
        severity: selectedSeverity || undefined,
        limit: 30,
        cursor: cursor || undefined,
      });

      if (isInitial) {
        setItems(res.items || []);
      } else {
        setItems((prev) => [...prev, ...(res.items || [])]);
      }
      setNextCursor(res.next_cursor);
      setHasMore(res.has_more);
    } catch (err) {
      if (showNotice) showNotice(err.message || "Failed to load activity logs.");
    } finally {
      setIsLoading(false);
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    loadLogs(true);
  }, [selectedGroup, selectedSeverity]);

  // Handle Verify Chain Integrity
  const handleVerifyChain = async () => {
    setIsVerifying(true);
    setVerifyResult(null);
    try {
      const res = await activityApi.verify();
      setVerifyResult(res);
      if (res.valid) {
        if (showNotice) showNotice(`Cryptographic audit chain verified (${res.total_records} records checked).`);
      } else {
        if (showNotice) showNotice(`Tamper detected! Broken link at record #${res.broken_at_id}.`);
      }
    } catch (err) {
      if (showNotice) showNotice(err.message || "Integrity verification failed.");
    } finally {
      setIsVerifying(false);
    }
  };

  // Handle Report Suspicious ("This wasn't me")
  const handleConfirmSuspicious = async () => {
    if (!suspiciousTarget) return;
    setIsReportingSuspicious(true);
    try {
      const res = await activityApi.reportSuspicious(suspiciousTarget.id);
      setSuspiciousTarget(null);
      if (showNotice) {
        showNotice(
          res.message || "Suspicious activity reported. Please consider changing your password and enabling 2FA."
        );
      }
      loadLogs(true);
    } catch (err) {
      if (showNotice) showNotice(err.message || "Failed to submit report.");
    } finally {
      setIsReportingSuspicious(false);
    }
  };

  const eventGroups = [
    { key: null, label: "All Activity" },
    { key: "auth", label: "Authentication" },
    { key: "file", label: "Files & Storage" },
    { key: "folder", label: "Folders" },
    { key: "security", label: "Security & 2FA" },
    { key: "mirror", label: "Mirrors" },
    { key: "integrity", label: "Health & Integrity" },
  ];

  const severities = [
    { key: null, label: "All Severities" },
    { key: "info", label: "Info" },
    { key: "notice", label: "Notice" },
    { key: "warning", label: "Warning" },
  ];

  return (
    <div className="space-y-6">
      {/* Header & Verification Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-tv-ink">Activity Log & Audit Trail</h2>
          <p className="text-xs text-tv-slate mt-0.5">
            Tamper-evident cryptographic log of all administrative, access, and data events.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Verify Integrity Button */}
          <button
            type="button"
            onClick={handleVerifyChain}
            disabled={isVerifying}
            className="h-8 px-3 bg-tv-sheet border border-tv-rule text-xs font-medium text-tv-ink hover:bg-tv-fog rounded flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {isVerifying ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-tv-ink" />
            )}
            Verify Chain Integrity
          </button>

          {/* Export CSV / JSON */}
          <a
            href={activityApi.getExportUrl("csv")}
            download
            className="h-8 px-3 bg-tv-sheet border border-tv-rule text-xs font-medium text-tv-ink hover:bg-tv-fog rounded flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </a>
          <a
            href={activityApi.getExportUrl("json")}
            download
            className="h-8 px-3 bg-tv-sheet border border-tv-rule text-xs font-medium text-tv-ink hover:bg-tv-fog rounded flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </a>
        </div>
      </div>

      {/* Verification Result Banner (if verified) */}
      {verifyResult && (
        <div
          className={`p-3 border rounded text-xs flex items-center justify-between ${
            verifyResult.valid
              ? "bg-tv-fog/60 border-tv-rule text-tv-ink"
              : "bg-tv-fault/10 border-tv-fault/20 text-tv-fault"
          }`}
        >
          <div className="flex items-center gap-2">
            {verifyResult.valid ? (
              <CheckCircle2 className="w-4 h-4 text-tv-ink" />
            ) : (
              <AlertOctagon className="w-4 h-4 text-tv-fault" />
            )}
            <span>{verifyResult.message}</span>
            {verifyResult.total_records !== undefined && (
              <span className="text-tv-slate">
                ({verifyResult.total_records} rows verified against SHA-256 parent hash chain)
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setVerifyResult(null)}
            className="text-xs hover:underline text-tv-slate"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-tv-sheet border border-tv-rule rounded">
        {/* Group pills */}
        <div className="flex flex-wrap items-center gap-1">
          {eventGroups.map((g) => (
            <button
              key={g.key || "all"}
              type="button"
              onClick={() => setSelectedGroup(g.key)}
              className={`px-2.5 py-1 text-xs rounded transition-colors ${
                selectedGroup === g.key
                  ? "bg-tv-ink text-tv-sheet font-medium"
                  : "text-tv-slate hover:text-tv-ink hover:bg-tv-fog"
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>

        {/* Severity filter dropdown */}
        <div className="flex items-center gap-2 text-xs">
          <span className="text-tv-slate">Severity:</span>
          <select
            value={selectedSeverity || ""}
            onChange={(e) => setSelectedSeverity(e.target.value || null)}
            className="h-7 px-2 bg-tv-fog border border-tv-rule rounded text-xs text-tv-ink focus:outline-none"
          >
            {severities.map((s) => (
              <option key={s.key || "all"} value={s.key || ""}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Activity Table */}
      <div className="bg-tv-sheet border border-tv-rule rounded overflow-hidden">
        {isLoading ? (
          <div className="py-16 flex flex-col items-center justify-center text-center space-y-2">
            <RefreshCw className="w-5 h-5 animate-spin text-tv-slate" />
            <p className="text-xs text-tv-slate">Loading audit records...</p>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center text-center space-y-2">
            <Clock className="w-6 h-6 text-tv-slate/50" />
            <p className="text-xs text-tv-slate">No audit records found for the selected filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-tv-rule bg-tv-fog/40 text-[11px] font-semibold text-tv-slate uppercase tracking-wider">
                  <th className="py-2.5 px-4 w-44">Date & Time</th>
                  <th className="py-2.5 px-4">Event Description</th>
                  <th className="py-2.5 px-4 w-28">Severity</th>
                  <th className="py-2.5 px-4 w-44">Client / IP</th>
                  <th className="py-2.5 px-4 w-32 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-tv-rule">
                {items.map((row) => {
                  const isLogin = row.event_type === "auth.login";
                  return (
                    <tr key={row.id} className="hover:bg-tv-fog/30 transition-colors">
                      {/* Timestamp */}
                      <td className="py-2.5 px-4 text-tv-slate tabular-nums whitespace-nowrap">
                        {formatDateWithPref(row.created_at, preferences.dateFormat)}
                      </td>

                      {/* Event description */}
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-tv-ink">
                          {row.human_event || row.event_type}
                        </div>
                        {row.target_label && (
                          <div className="text-[11px] text-tv-slate mt-0.5 truncate max-w-md">
                            Target: <span className="font-mono text-tv-ink">{row.target_label}</span>
                          </div>
                        )}
                      </td>

                      {/* Severity badge */}
                      <td className="py-2.5 px-4">
                        <span
                          className={`inline-block px-2 py-0.5 text-[10px] font-medium rounded uppercase tracking-wider ${
                            row.severity === "warning"
                              ? "bg-tv-fault/10 text-tv-fault border border-tv-fault/20"
                              : row.severity === "notice"
                              ? "bg-tv-ink text-tv-sheet"
                              : "bg-tv-fog text-tv-slate border border-tv-rule"
                          }`}
                        >
                          {row.severity}
                        </span>
                      </td>

                      {/* Client / IP */}
                      <td className="py-2.5 px-4 text-tv-slate whitespace-nowrap">
                        <div>{row.user_agent_summary || "Browser"}</div>
                        {row.ip_coarse && (
                          <div className="text-[11px] font-mono text-tv-slate/70">
                            {row.ip_coarse}
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isLogin && (
                          <button
                            type="button"
                            onClick={() => setSuspiciousTarget(row)}
                            className="text-[11px] text-tv-slate hover:text-tv-fault hover:underline"
                          >
                            This wasn't me
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Load More Button */}
        {hasMore && (
          <div className="p-3 border-t border-tv-rule text-center bg-tv-fog/20">
            <button
              type="button"
              disabled={isLoadingMore}
              onClick={() => loadLogs(false, nextCursor)}
              className="px-4 py-1.5 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-sheet transition-colors disabled:opacity-40"
            >
              {isLoadingMore ? "Loading more..." : "Load Older Records"}
            </button>
          </div>
        )}
      </div>

      {/* SUSPICIOUS ACTIVITY CONFIRMATION MODAL */}
      {suspiciousTarget && (
        <div className="fixed inset-0 z-50 bg-tv-ink/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-tv-sheet border border-tv-rule rounded-panel max-w-md w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded bg-tv-fault/10 border border-tv-fault/20 flex items-center justify-center shrink-0">
                <AlertOctagon className="w-5 h-5 text-tv-fault" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-tv-ink">Report Unrecognized Sign In</h3>
                <p className="text-xs text-tv-slate mt-0.5">
                  Event: {suspiciousTarget.human_event || "Sign in"}
                </p>
              </div>
            </div>

            <p className="text-xs text-tv-slate leading-relaxed mb-4">
              Reporting this event will immediately record a security alert in your audit trail and flag the session. If you believe your account was accessed without authorization, we recommend signing out other sessions and enabling Two-Factor Authentication.
            </p>

            <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded text-xs space-y-1 mb-5">
              <div>
                <span className="text-tv-slate">Device: </span>
                <span className="font-medium text-tv-ink">{suspiciousTarget.user_agent_summary}</span>
              </div>
              <div>
                <span className="text-tv-slate">IP Address: </span>
                <span className="font-mono text-tv-ink">{suspiciousTarget.ip_coarse}</span>
              </div>
              <div>
                <span className="text-tv-slate">Timestamp: </span>
                <span className="text-tv-ink">{formatDateWithPref(suspiciousTarget.created_at, preferences.dateFormat)}</span>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSuspiciousTarget(null)}
                disabled={isReportingSuspicious}
                className="flex-1 h-9 px-3 border border-tv-rule rounded text-xs font-medium text-tv-slate hover:text-tv-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSuspicious}
                disabled={isReportingSuspicious}
                className="flex-1 h-9 bg-tv-fault text-white rounded text-xs font-medium hover:opacity-90 disabled:opacity-40 flex items-center justify-center gap-1.5"
              >
                {isReportingSuspicious ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  "Report as Suspicious"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

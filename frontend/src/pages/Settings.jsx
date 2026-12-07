import React, { useState, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useAuth } from "../lib/auth-context";
import { driveApi, authApi, importApi, statsApi, sessionsApi, devicesApi } from "../lib/api";
import { FEATURES, calculateStorageBreakdown, normalizeServerStorageStats } from "../lib/features";
import { preferencesStore } from "../lib/preferences";
import { messages } from "../lib/messages";
import { formatBytes, maskPhoneNumber, formatDateWithPref } from "../lib/formatters";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Tooltip } from "../components/tooltip";
import { ImportWizard } from "../components/import-wizard";
import { SyncPanel } from "../components/sync-panel";
import { IndexProtectionCard } from "../components/IndexProtectionCard";
import { FileHealthCard } from "../components/FileHealthCard";
import { MirrorsCard } from "../components/MirrorsCard";
import { TwoFactorAuthCard } from "../components/TwoFactorAuthCard";
import { LockedFolderSettingsCard } from "../components/LockedFolderSettingsCard";
import { ActivityLogPanel } from "../components/ActivityLogPanel";
import { m, AnimatePresence, motionSpring, motionEasings, slowMotionStore } from "../lib/motion";
import {
  User,
  HardDrive,
  Shield,
  Database,
  Palette,
  Smartphone,
  AlertOctagon,
  Check,
  Eye,
  Trash2,
  Copy,
  Clock,
  Sparkles,
  RefreshCw,
  Info,
  Laptop,
  DownloadCloud,
} from "lucide-react";

export default function Settings() {
  const { tab = "profile" } = useParams();
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [activeTab, setActiveTab] = useState(tab);
  const [preferences, setPreferences] = useState(preferencesStore.get());
  const [isSlowMotion, setIsSlowMotion] = useState(slowMotionStore.get());

  useEffect(() => {
    return slowMotionStore.subscribe((val) => setIsSlowMotion(val));
  }, []);

  // Storage data state
  const [storageData, setStorageData] = useState(null);
  const [isStorageLoading, setIsStorageLoading] = useState(false);
  const [storageFiles, setStorageFiles] = useState([]);
  const [storageFolders, setStorageFolders] = useState([]);

  // Import sources state
  const [importSources, setImportSources] = useState([]);
  const [isImportSourcesLoading, setIsImportSourcesLoading] = useState(false);
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [syncingSourceId, setSyncingSourceId] = useState(null);

  // Active sessions state
  const [sessions, setSessions] = useState([]);
  const [isSessionsLoading, setIsSessionsLoading] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState(null);

  // Connected mobile devices state
  const [devices, setDevices] = useState([]);
  const [isDevicesLoading, setIsDevicesLoading] = useState(false);
  const [disconnectingDeviceId, setDisconnectingDeviceId] = useState(null);

  // Confirmation dialogs
  const [confirmDialog, setConfirmDialog] = useState({
    isOpen: false,
    title: "",
    description: "",
    confirmLabel: "Confirm",
    isDestructive: false,
    typedConfirmationPrompt: null,
    onConfirm: () => {},
  });

  // Action status toast
  const [statusNotice, setStatusNotice] = useState(null);

  useEffect(() => {
    setActiveTab(tab || "profile");
  }, [tab]);

  useEffect(() => {
    return preferencesStore.subscribe((next) => {
      setPreferences(next);
    });
  }, []);

  const showNotice = (msg) => {
    setStatusNotice(msg);
    setTimeout(() => setStatusNotice(null), 4000);
  };

  // Fetch files and folders when Storage tab is visited
  useEffect(() => {
    if (activeTab === "storage" && !storageData) {
      loadStorageData();
    }
  }, [activeTab]);

  const loadStorageData = async () => {
    setIsStorageLoading(true);
    try {
      if (FEATURES.ENABLE_STORAGE_STATS_ENDPOINT) {
        const serverStats = await statsApi.getStorage();
        setStorageFiles(serverStats.largest_files || []);
        setStorageFolders([]);
        setStorageData(normalizeServerStorageStats(serverStats));
        return;
      }

      // Fallback: Load all files (no folder filter) and all folders
      const [filesRes, foldersRes] = await Promise.all([
        driveApi.getFiles(null).catch(() => ({ files: [] })),
        driveApi.getFolders(null).catch(() => []),
      ]);

      const files = filesRes.files || (Array.isArray(filesRes) ? filesRes : []);
      const folders = Array.isArray(foldersRes) ? foldersRes : [];

      setStorageFiles(files);
      setStorageFolders(folders);

      const calculated = calculateStorageBreakdown(files, folders);
      setStorageData(calculated);
    } catch {
      showNotice("Failed to calculate storage breakdown.");
    } finally {
      setIsStorageLoading(false);
    }
  };

  const loadActiveSessions = async () => {
    if (!FEATURES.ENABLE_BACKEND_SESSIONS) return;
    setIsSessionsLoading(true);
    try {
      const res = await sessionsApi.list();
      setSessions(res.sessions || []);
    } catch {
      showNotice("Failed to load active sessions.");
    } finally {
      setIsSessionsLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "security" && FEATURES.ENABLE_BACKEND_SESSIONS) {
      loadActiveSessions();
    }
    if (activeTab === "devices" && FEATURES.ENABLE_MOBILE_DEVICES_SYNC) {
      loadConnectedDevices();
    }
  }, [activeTab]);

  const loadConnectedDevices = async () => {
    if (!FEATURES.ENABLE_MOBILE_DEVICES_SYNC) return;
    setIsDevicesLoading(true);
    try {
      const res = await devicesApi.list();
      setDevices(res.devices || []);
    } catch {
      showNotice("Failed to load connected devices.");
    } finally {
      setIsDevicesLoading(false);
    }
  };

  const handleDisconnectDevice = async (deviceId) => {
    setDisconnectingDeviceId(deviceId);
    try {
      await devicesApi.disconnect(deviceId);
      setDevices((prev) => prev.filter((d) => d.id !== deviceId));
      showNotice("Device disconnected.");
    } catch {
      showNotice("Failed to disconnect device.");
    } finally {
      setDisconnectingDeviceId(null);
    }
  };

  const handleRevokeSession = async (sessionId) => {
    setRevokingSessionId(sessionId);
    try {
      await sessionsApi.revoke(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      showNotice("Session revoked.");
    } catch {
      showNotice("Failed to revoke session.");
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleRevokeOtherSessions = async () => {
    try {
      await sessionsApi.revokeOther();
      setSessions((prev) => prev.filter((s) => s.is_current));
      showNotice("All other active sessions revoked.");
    } catch {
      showNotice("Failed to revoke other sessions.");
    }
  };

  useEffect(() => {
    if (activeTab === "import") {
      loadImportSources();
    }
  }, [activeTab]);

  const loadImportSources = async () => {
    setIsImportSourcesLoading(true);
    try {
      const res = await importApi.getSources();
      setImportSources(res || []);
    } catch {
      showNotice("Failed to load import sources.");
    } finally {
      setIsImportSourcesLoading(false);
    }
  };

  const handleSyncSource = async (sourceId) => {
    setSyncingSourceId(sourceId);
    try {
      const res = await importApi.syncSource(sourceId);
      showNotice(
        `Sync completed: ${res.new_files_imported} new files, ${res.missing_files_flagged} missing files flagged.`
      );
      loadImportSources();
    } catch (err) {
      showNotice(err.message || "Sync failed.");
    } finally {
      setSyncingSourceId(null);
    }
  };

  const handleDisconnectSource = (source) => {
    setConfirmDialog({
      isOpen: true,
      title: `Disconnect "${source.title}"?`,
      description:
        "TeleVault will stop syncing this channel. Files currently stored in Telegram will not be affected.",
      confirmLabel: "Disconnect",
      isDestructive: true,
      onConfirm: async () => {
        try {
          await importApi.disconnectSource(source.id, false);
          showNotice(`Disconnected "${source.title}".`);
          setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
          loadImportSources();
        } catch {
          showNotice("Failed to disconnect source.");
        }
      },
    });
  };

  const handleTabChange = (tKey) => {
    setActiveTab(tKey);
    navigate(`/settings/${tKey}`);
  };

  // Preference change handler
  const handlePreferenceChange = (key, value) => {
    preferencesStore.set({ [key]: value });
    showNotice(`Preference updated.`);
  };

  // Storage Duplicate Cleanup
  const handleCleanDuplicates = async (dupGroup) => {
    if (!dupGroup || dupGroup.files.length <= 1) return;
    const [keepFile, ...removeFiles] = dupGroup.files;

    try {
      for (const rf of removeFiles) {
        await driveApi.deleteFile(rf.id);
      }
      showNotice(`Kept "${keepFile.name}", moved ${removeFiles.length} duplicate(s) to trash.`);
      // Reload storage data
      loadStorageData();
    } catch {
      showNotice("Failed to delete duplicates.");
    }
  };

  // Delete single file from Storage tab
  const handleDeleteFile = (file) => {
    setConfirmDialog({
      isOpen: true,
      title: "Move to Trash?",
      description: `Move "${file.name}" to Trash? You can restore it within 30 days.`,
      confirmLabel: "Move to Trash",
      isDestructive: true,
      typedConfirmationPrompt: null,
      onConfirm: async () => {
        try {
          await driveApi.deleteFile(file.id);
          showNotice(`Moved "${file.name}" to Trash.`);
          setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
          loadStorageData();
        } catch {
          showNotice("Failed to move file to trash.");
        }
      },
    });
  };

  // Danger Zone - Sign Out Everywhere
  const handleSignOutEverywhere = () => {
    setConfirmDialog({
      isOpen: true,
      title: "Sign Out Everywhere?",
      description: "This will terminate all active TeleVault sessions on all devices.",
      confirmLabel: "Sign Out Everywhere",
      isDestructive: true,
      typedConfirmationPrompt: null,
      onConfirm: async () => {
        if (FEATURES.ENABLE_BACKEND_SESSIONS) {
          await sessionsApi.revokeOther().catch(() => {});
        }
        logout();
      },
    });
  };

  // Danger Zone - Delete All Data
  const handleDeleteAllData = () => {
    setConfirmDialog({
      isOpen: true,
      title: "Delete All Vault Data?",
      description:
        "This will permanently delete all files, folders, and settings from TeleVault. This action CANNOT be undone.",
      confirmLabel: "Delete Everything",
      isDestructive: true,
      typedConfirmationPrompt: "DELETE EVERYTHING",
      onConfirm: async () => {
        try {
          await driveApi.emptyTrash().catch(() => {});
          logout();
          window.location.href = "/login";
        } catch {
          showNotice("Failed to delete all data.");
        }
      },
    });
  };

  const navItems = [
    { key: "profile", label: messages.settings.tabs.profile, icon: User },
    { key: "storage", label: messages.settings.tabs.storage, icon: HardDrive },
    { key: "import", label: "Import & Sync", icon: DownloadCloud },
    { key: "security", label: messages.settings.tabs.security, icon: Shield },
    { key: "backup", label: messages.settings.tabs.backup, icon: Database },
    { key: "activity", label: "Activity Log", icon: Clock },
    { key: "appearance", label: messages.settings.tabs.appearance, icon: Palette },
    { key: "devices", label: messages.settings.tabs.devices, icon: Smartphone },
    { key: "dangerZone", label: messages.settings.tabs.dangerZone, icon: AlertOctagon, isDanger: true },
  ];

  const displayName = user?.first_name
    ? `${user.first_name} ${user.last_name || ""}`.trim()
    : "Vault User";
  const initials = displayName
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-tv-fog">
      {/* Toast Notice */}
      {statusNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 bg-tv-ink text-tv-sheet text-xs px-4 py-2.5 rounded shadow-lg border border-tv-rule flex items-center gap-2"
        >
          <span>{statusNotice}</span>
        </div>
      )}

      {/* Confirmation Modal */}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmLabel={confirmDialog.confirmLabel}
        isDestructive={confirmDialog.isDestructive}
        typedConfirmationPrompt={confirmDialog.typedConfirmationPrompt}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog((prev) => ({ ...prev, isOpen: false }))}
      />

      {/* Header */}
      <div className="h-14 px-6 border-b border-tv-rule flex items-center justify-between bg-tv-sheet shrink-0">
        <h1 className="text-base font-semibold text-tv-ink">Settings</h1>
      </div>

      {/* Main Settings Layout */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {/* Mobile Tabs Row (visible on small screens) */}
        <div className="md:hidden flex items-center gap-1 overflow-x-auto p-2 bg-tv-sheet border-b border-tv-rule shrink-0 relative">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleTabChange(item.key)}
                className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded text-xs whitespace-nowrap transition-colors ${
                  isActive
                    ? "text-tv-ink font-medium"
                    : "text-tv-slate hover:text-tv-ink hover:bg-tv-fog/60"
                } ${item.isDanger ? "text-tv-fault" : ""}`}
              >
                {isActive && (
                  <m.div
                    layoutId="settings-mobile-pill"
                    className="absolute inset-0 bg-tv-fog border border-tv-rule rounded -z-10"
                    transition={motionSpring}
                  />
                )}
                <Icon className="w-3.5 h-3.5 relative z-10" />
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Desktop Left Sub-navigation */}
        <nav
          aria-label="Settings navigation"
          className="hidden md:flex flex-col w-56 bg-tv-sheet border-r border-tv-rule py-4 px-3 space-y-1 shrink-0"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleTabChange(item.key)}
                className={`relative w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded transition-colors text-left ${
                  isActive
                    ? "text-tv-ink font-medium"
                    : "text-tv-slate hover:text-tv-ink hover:bg-tv-fog/60"
                } ${item.isDanger && !isActive ? "text-tv-fault hover:text-tv-fault" : ""}`}
              >
                {isActive && (
                  <m.div
                    layoutId="settings-desktop-pill"
                    className="absolute inset-0 bg-tv-fog border border-tv-rule rounded -z-10"
                    transition={motionSpring}
                  />
                )}
                <Icon className={`w-4 h-4 shrink-0 relative z-10 ${item.isDanger ? "text-tv-fault" : ""}`} />
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Tab Content Panel */}
        <div className="flex-1 overflow-y-auto p-6 md:p-8 max-w-4xl">
          {/* PROFILE TAB */}
          {activeTab === "profile" && (
            <section aria-labelledby="profile-heading" className="space-y-6">
              <div>
                <h2 id="profile-heading" className="text-sm font-semibold text-tv-ink">
                  {messages.settings.profile.heading}
                </h2>
                <p className="text-xs text-tv-slate mt-0.5">
                  {messages.settings.profile.description}
                </p>
              </div>

              {/* Avatar & Display Name */}
              <div className="p-5 bg-tv-sheet border border-tv-rule rounded flex items-center gap-4">
                <div className="w-16 h-16 rounded bg-tv-ink text-tv-sheet text-lg font-bold flex items-center justify-center shrink-0 shadow-sm">
                  {initials || "TV"}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-semibold text-tv-ink">{displayName}</span>
                    {user?.is_premium && (
                      <span className="px-2 py-0.5 text-[10px] font-semibold bg-tv-marigold/10 border border-tv-marigold text-tv-ink rounded">
                        {messages.settings.profile.premiumUser}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-tv-slate font-mono mt-0.5">
                    {user?.username ? `@${user.username}` : "No username set"}
                  </div>
                </div>
              </div>

              {/* Info Grid */}
              <div className="bg-tv-sheet border border-tv-rule rounded divide-y divide-tv-rule text-xs">
                <div className="p-4 flex items-center justify-between">
                  <span className="text-tv-slate">{messages.settings.profile.telegramName}</span>
                  <span className="font-medium text-tv-ink">{displayName}</span>
                </div>
                <div className="p-4 flex items-center justify-between">
                  <span className="text-tv-slate">{messages.settings.profile.username}</span>
                  <span className="font-mono text-tv-ink">{user?.username ? `@${user.username}` : "—"}</span>
                </div>
                <div className="p-4 flex items-center justify-between">
                  <span className="text-tv-slate">{messages.settings.profile.phoneNumber}</span>
                  <span className="font-mono text-tv-ink">
                    {maskPhoneNumber(user?.phone_number || "")}
                  </span>
                </div>
                <div className="p-4 flex items-center justify-between">
                  <span className="text-tv-slate">{messages.settings.profile.telegramAccountType}</span>
                  <span className="font-medium text-tv-ink">
                    {user?.is_premium ? "Telegram Premium (4 GB limit)" : "Standard (2 GB limit)"}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* STORAGE TAB */}
          {activeTab === "storage" && (
            <section aria-labelledby="storage-heading" className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 id="storage-heading" className="text-sm font-semibold text-tv-ink">
                      {messages.settings.storage.heading}
                    </h2>
                    {storageData?.isEstimate && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono text-tv-slate bg-tv-fog border border-tv-rule rounded">
                        {messages.settings.storage.estimateBadge}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-tv-slate mt-0.5">
                    {messages.settings.storage.description}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadStorageData}
                  disabled={isStorageLoading}
                  className="px-3 py-1.5 border border-tv-rule rounded text-xs text-tv-slate hover:text-tv-ink hover:bg-tv-sheet flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isStorageLoading ? "animate-spin" : ""}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {/* Metric Overview Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 bg-tv-sheet border border-tv-rule rounded">
                  <div className="text-xs text-tv-slate">{messages.settings.storage.totalUsed}</div>
                  <div className="text-xl font-semibold text-tv-ink mt-1 font-mono">
                    {storageData ? formatBytes(storageData.totalUsed) : "—"}
                  </div>
                  <div className="text-[11px] text-tv-slate mt-0.5">Free & Unlimited via Telegram</div>
                </div>
                <div className="p-4 bg-tv-sheet border border-tv-rule rounded">
                  <div className="text-xs text-tv-slate">{messages.settings.storage.filesCount}</div>
                  <div className="text-xl font-semibold text-tv-ink mt-1 font-mono">
                    {storageData ? storageData.filesCount : "0"}
                  </div>
                  <div className="text-[11px] text-tv-slate mt-0.5">Indexed files</div>
                </div>
                <div className="p-4 bg-tv-sheet border border-tv-rule rounded">
                  <div className="text-xs text-tv-slate">{messages.settings.storage.foldersCount}</div>
                  <div className="text-xl font-semibold text-tv-ink mt-1 font-mono">
                    {storageData ? storageData.foldersCount : "0"}
                  </div>
                  <div className="text-[11px] text-tv-slate mt-0.5">Directory hierarchy</div>
                </div>
              </div>

              {/* ONE Segmented Horizontal Bar (No pie or donut charts) */}
              <div className="p-5 bg-tv-sheet border border-tv-rule rounded space-y-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-tv-ink">Categorized Storage</span>
                  <span className="text-tv-slate">
                    {storageData ? formatBytes(storageData.totalUsed) : "0 B"} total
                  </span>
                </div>

                {/* Progress track */}
                <div className="h-4 w-full flex rounded overflow-hidden bg-tv-fog border border-tv-rule">
                  {storageData?.categories.map((cat) => {
                    if (cat.percentage <= 0) return null;
                    return (
                      <div
                        key={cat.id}
                        style={{ width: `${Math.max(cat.percentage, 1.5)}%`, backgroundColor: cat.color }}
                        title={`${cat.label}: ${formatBytes(cat.bytes)} (${cat.percentage.toFixed(1)}%)`}
                        className="h-full transition-all duration-300 relative group cursor-pointer"
                      />
                    );
                  })}
                  {(!storageData || storageData.totalUsed === 0) && (
                    <div className="w-full h-full bg-tv-fog" />
                  )}
                </div>

                {/* Legend with sizes underneath */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-tv-rule/60 text-xs">
                  {storageData?.categories.map((cat) => (
                    <div key={cat.id} className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: cat.color }} />
                      <span className="text-tv-ink font-medium">{cat.label}</span>
                      <span className="text-tv-slate font-mono ml-auto">{formatBytes(cat.bytes)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Largest Files Table (Top 20) */}
              <div className="bg-tv-sheet border border-tv-rule rounded overflow-hidden">
                <div className="p-4 border-b border-tv-rule">
                  <h3 className="text-xs font-semibold text-tv-ink">
                    {messages.settings.storage.largestFilesTitle}
                  </h3>
                  <p className="text-[11px] text-tv-slate mt-0.5">
                    {messages.settings.storage.largestFilesDesc}
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-tv-fog border-b border-tv-rule text-tv-slate">
                      <tr>
                        <th className="px-4 py-2 font-medium">Name</th>
                        <th className="px-4 py-2 font-medium">Size</th>
                        <th className="px-4 py-2 font-medium">Date</th>
                        <th className="px-4 py-2 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-tv-rule">
                      {storageData?.largestFiles.length > 0 ? (
                        storageData.largestFiles.map((file) => (
                          <tr key={file.id} className="hover:bg-tv-fog/50 transition-colors">
                            <td className="px-4 py-2.5 max-w-xs truncate">
                              <div className="flex items-center gap-2">
                                <FileTypeIcon name={file.name} mimeType={file.mime_type} size="sm" />
                                <span className="font-medium text-tv-ink truncate">{file.name}</span>
                              </div>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-tv-slate whitespace-nowrap">
                              {formatBytes(file.size)}
                            </td>
                            <td className="px-4 py-2.5 text-tv-slate whitespace-nowrap">
                              {formatDateWithPref(file.created_at, preferences.dateFormat)}
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1">
                                <Link
                                  to={`/drive?preview=${file.id}`}
                                  className="p-1 rounded text-tv-slate hover:text-tv-ink hover:bg-tv-fog"
                                  title="Open Preview"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </Link>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteFile(file)}
                                  className="p-1 rounded text-tv-slate hover:text-tv-fault hover:bg-tv-fog"
                                  title="Delete File"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-tv-slate">
                            No files indexed in your vault yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Duplicate Files Section */}
              <div className="bg-tv-sheet border border-tv-rule rounded p-5 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-tv-ink">
                    {messages.settings.storage.duplicatesTitle}
                  </h3>
                  <p className="text-[11px] text-tv-slate mt-0.5">
                    {messages.settings.storage.duplicatesDesc}
                  </p>
                </div>

                {storageData?.duplicates.length > 0 ? (
                  <div className="space-y-3">
                    {storageData.duplicates.map((group) => (
                      <div
                        key={group.hash}
                        className="p-3 bg-tv-fog/40 border border-tv-rule rounded flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-tv-ink truncate">
                            {group.files[0]?.name}
                          </div>
                          <div className="text-[11px] text-tv-slate flex items-center gap-2 mt-0.5">
                            <span>{group.count} copies</span>
                            <span>•</span>
                            <span className="font-mono">{formatBytes(group.size)} each</span>
                            <span>•</span>
                            <span className="text-tv-fault font-mono">
                              +{formatBytes(group.wastedBytes)} duplicate
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCleanDuplicates(group)}
                          className="px-3 py-1.5 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 shrink-0"
                        >
                          {messages.settings.storage.keepOneAction}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-tv-slate py-2">
                    No duplicate files found in your vault.
                  </div>
                )}
              </div>

              {/* Old Large Items */}
              <div className="bg-tv-sheet border border-tv-rule rounded p-5 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-tv-ink">
                    {messages.settings.storage.oldItemsTitle}
                  </h3>
                  <p className="text-[11px] text-tv-slate mt-0.5">
                    {messages.settings.storage.oldItemsDesc}
                  </p>
                </div>

                {storageData?.oldItems.length > 0 ? (
                  <div className="divide-y divide-tv-rule text-xs">
                    {storageData.oldItems.map((file) => (
                      <div key={file.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 truncate">
                          <div className="font-medium text-tv-ink truncate">{file.name}</div>
                          <div className="text-[11px] text-tv-slate font-mono">
                            {formatBytes(file.size)} • Uploaded{" "}
                            {formatDateWithPref(file.created_at, preferences.dateFormat)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteFile(file)}
                          className="px-2.5 py-1 text-xs border border-tv-rule text-tv-slate hover:text-tv-fault hover:border-tv-fault rounded"
                        >
                          Trash
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-tv-slate py-2">
                    No old large items (&gt; 50 MB, &gt; 1 year) found.
                  </div>
                )}
              </div>
            </section>
          )}

          {/* IMPORT & SYNC TAB */}
          {activeTab === "import" && (
            <section aria-labelledby="import-heading" className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 id="import-heading" className="text-sm font-semibold text-tv-ink">
                    Import & Sync Channels
                  </h2>
                  <p className="text-xs text-tv-slate mt-0.5">
                    Index existing Telegram channels, groups, or Saved Messages into TeleVault without downloading or re-uploading.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href="/sync"
                    className="px-3 py-1.5 border border-tv-rule bg-tv-sheet hover:bg-tv-fog rounded text-xs font-medium text-tv-ink transition-colors"
                  >
                    Open Sync center
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowImportWizard(true)}
                    className="px-3.5 py-1.5 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 transition-opacity flex items-center gap-1.5 shadow-sm"
                  >
                    <DownloadCloud className="w-3.5 h-3.5" />
                    <span>Connect Channel</span>
                  </button>
                </div>
              </div>

              {/* Real-time Sync Progress Panel (full card) */}
              <SyncPanel isEmbedded={true} />

              {isImportSourcesLoading ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-tv-slate text-xs">
                  <RefreshCw className="w-5 h-5 animate-spin text-tv-ink" />
                  <span>Loading connected channels...</span>
                </div>
              ) : importSources.length === 0 ? (
                <div className="p-8 bg-tv-sheet border border-tv-rule rounded text-center space-y-3">
                  <div className="w-12 h-12 rounded-full bg-tv-fog border border-tv-rule flex items-center justify-center mx-auto text-tv-slate">
                    <DownloadCloud className="w-6 h-6 stroke-1 text-tv-ink" />
                  </div>
                  <div className="max-w-md mx-auto">
                    <h3 className="text-xs font-semibold text-tv-ink">No channels connected yet</h3>
                    <p className="text-[11px] text-tv-slate mt-1 leading-relaxed">
                      Connect any Telegram channel where you have files stored. TeleVault will index the photos, videos, and documents so you can browse, preview, and organize them seamlessly.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowImportWizard(true)}
                    className="px-4 py-2 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-1.5"
                  >
                    <span>Connect Channel or Group</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {importSources.map((source) => (
                    <div
                      key={source.id}
                      className="p-5 bg-tv-sheet border border-tv-rule rounded space-y-4"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-tv-fog border border-tv-rule flex items-center justify-center text-tv-ink font-semibold text-xs shrink-0">
                            {source.title.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-xs font-semibold text-tv-ink">{source.title}</h3>
                              <span className="px-2 py-0.5 text-[10px] rounded bg-tv-fog border border-tv-rule text-tv-slate font-medium capitalize">
                                {source.status}
                              </span>
                            </div>
                            <div className="text-[11px] text-tv-slate mt-0.5 flex items-center gap-2">
                              <span>ID: {source.tg_channel_id}</span>
                              {source.username && <span>• @{source.username}</span>}
                              <span>• {source.total_files_indexed.toLocaleString()} files indexed</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleSyncSource(source.id)}
                            disabled={syncingSourceId === source.id}
                            className="px-3 h-8 rounded border border-tv-rule bg-tv-sheet hover:bg-tv-fog text-xs font-medium text-tv-ink transition-colors flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                syncingSourceId === source.id ? "animate-spin" : ""
                              }`}
                            />
                            <span>{syncingSourceId === source.id ? "Syncing..." : "Sync now"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDisconnectSource(source)}
                            className="px-3 h-8 rounded border border-tv-rule bg-tv-sheet hover:bg-tv-fog text-xs font-medium text-tv-fault transition-colors"
                          >
                            Disconnect
                          </button>
                        </div>
                      </div>

                      {/* Sync details & Auto-sync options */}
                      <div className="pt-3 border-t border-tv-rule flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                        <div className="text-[11px] text-tv-slate flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-tv-slate" />
                          <span>
                            Last synced:{" "}
                            {source.last_synced_at
                              ? new Date(source.last_synced_at).toLocaleString()
                              : "Never"}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-tv-slate">Auto-sync:</span>
                          <select
                            value={source.auto_sync || "off"}
                            onChange={async (e) => {
                              const newSync = e.target.value;
                              try {
                                await importApi.startImport(source.id, { auto_sync: newSync });
                                showNotice(`Auto-sync set to ${newSync}`);
                                loadImportSources();
                              } catch {
                                showNotice("Failed to update auto-sync.");
                              }
                            }}
                            className="h-7 px-2 bg-tv-fog border border-tv-rule rounded text-xs text-tv-ink focus:outline-none"
                          >
                            <option value="off">Off (Manual)</option>
                            <option value="15m">Every 15 min</option>
                            <option value="1h">Every 1 hour</option>
                            <option value="1d">Every 1 day</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SECURITY TAB */}
          {activeTab === "security" && (
            <section aria-labelledby="security-heading" className="space-y-6">
              <div>
                <h2 id="security-heading" className="text-sm font-semibold text-tv-ink">
                  {messages.settings.security.heading}
                </h2>
                <p className="text-xs text-tv-slate mt-0.5">
                  {messages.settings.security.description}
                </p>
              </div>

              {/* Dedicated Account Reminder Card */}
              <div className="p-4 bg-tv-sheet border-l-4 border-l-tv-ink border border-tv-rule rounded flex items-start gap-3">
                <Shield className="w-5 h-5 text-tv-ink shrink-0 mt-0.5" />
                <div className="text-xs text-tv-slate leading-relaxed">
                  {messages.settings.security.dedicatedAccountReminder}
                </div>
              </div>

              {/* Tier 1 Two-Factor Authentication & Trusted Devices (T1-4) */}
              {FEATURES.ENABLE_2FA && (
                <TwoFactorAuthCard showNotice={showNotice} />
              )}

              {/* Auto-Lock Timer Selection */}
              <div className="p-5 bg-tv-sheet border border-tv-rule rounded space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold text-tv-ink">
                      {messages.settings.security.autoLockTitle}
                    </h3>
                    <p className="text-[11px] text-tv-slate mt-0.5">
                      {messages.settings.security.autoLockDesc}
                    </p>
                  </div>
                  <select
                    value={preferences.autoLockMinutes}
                    onChange={(e) => handlePreferenceChange("autoLockMinutes", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="off">Off (Never)</option>
                    <option value="5">5 minutes</option>
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                    <option value="60">60 minutes</option>
                  </select>
                </div>
              </div>

              {/* Active Sessions List */}
              <div className="bg-tv-sheet border border-tv-rule rounded p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold text-tv-ink">
                      {messages.settings.security.activeSessions}
                    </h3>
                    <p className="text-[11px] text-tv-slate mt-0.5">
                      Devices currently authorized with access to your Telegram channel.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={FEATURES.ENABLE_BACKEND_SESSIONS ? handleRevokeOtherSessions : handleSignOutEverywhere}
                    className="px-2.5 py-1 text-xs border border-tv-rule text-tv-slate hover:text-tv-ink rounded"
                  >
                    {messages.settings.security.signOutAllOthers}
                  </button>
                </div>

                <div className="space-y-2">
                  {FEATURES.ENABLE_BACKEND_SESSIONS ? (
                    isSessionsLoading ? (
                      <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded text-xs text-tv-slate">
                        Loading active sessions...
                      </div>
                    ) : sessions.length === 0 ? (
                      <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded flex items-center justify-between text-xs">
                        <div className="flex items-center gap-3">
                          <Laptop className="w-4 h-4 text-tv-slate" />
                          <div>
                            <div className="font-medium text-tv-ink flex items-center gap-2">
                              <span>Web Browser (Current Device)</span>
                              <span className="px-1.5 py-0.2 text-[10px] font-medium bg-tv-ink text-tv-sheet rounded">
                                {messages.settings.security.currentSession}
                              </span>
                            </div>
                            <div className="text-[11px] text-tv-slate mt-0.5">
                              Active now • Local session
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      sessions.map((s) => (
                        <div
                          key={s.id}
                          className="p-3 bg-tv-fog/50 border border-tv-rule rounded flex items-center justify-between text-xs"
                        >
                          <div className="flex items-center gap-3">
                            <Laptop className="w-4 h-4 text-tv-slate" />
                            <div>
                              <div className="font-medium text-tv-ink flex items-center gap-2">
                                <span>{s.device || "Web Browser"}</span>
                                {s.is_current && (
                                  <span className="px-1.5 py-0.2 text-[10px] font-medium bg-tv-ink text-tv-sheet rounded">
                                    {messages.settings.security.currentSession}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-tv-slate mt-0.5">
                                {s.is_current ? "Active now" : `Last active ${formatDateWithPref(s.last_active, preferences.dateFormat)}`}
                                {s.ip_address ? ` • IP: ${s.ip_address}` : ""}
                              </div>
                            </div>
                          </div>
                          {!s.is_current && (
                            <button
                              type="button"
                              disabled={revokingSessionId === s.id}
                              onClick={() => handleRevokeSession(s.id)}
                              className="px-2.5 py-1 text-[11px] border border-tv-rule text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
                            >
                              {revokingSessionId === s.id ? "Revoking..." : "Revoke"}
                            </button>
                          )}
                        </div>
                      ))
                    )
                  ) : (
                    <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded flex items-center justify-between text-xs">
                      <div className="flex items-center gap-3">
                        <Laptop className="w-4 h-4 text-tv-slate" />
                        <div>
                          <div className="font-medium text-tv-ink flex items-center gap-2">
                            <span>Web Browser (Current Device)</span>
                            <span className="px-1.5 py-0.2 text-[10px] font-medium bg-tv-ink text-tv-sheet rounded">
                              {messages.settings.security.currentSession}
                            </span>
                          </div>
                          <div className="text-[11px] text-tv-slate mt-0.5">
                            Active now • IP: Local session
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {!FEATURES.ENABLE_BACKEND_SESSIONS && (
                  <p className="text-[11px] text-tv-slate italic">
                    Note: Backend remote session termination is pending implementation in{" "}
                    <code className="font-mono text-tv-ink">GET/DELETE /api/auth/sessions</code>.
                  </p>
                )}
              </div>

              {/* Tier 1 Locked Folder (Client-Side Encryption) T1-5 */}
              {FEATURES.ENABLE_LOCKED_FOLDER && (
                <LockedFolderSettingsCard showNotice={showNotice} />
              )}
            </section>
          )}

          {/* BACKUP TAB */}
          {activeTab === "backup" && (
            <section aria-labelledby="backup-heading" className="space-y-6">
              <div>
                <h2 id="backup-heading" className="text-sm font-semibold text-tv-ink">
                  {messages.settings.backup.heading}
                </h2>
                <p className="text-xs text-tv-slate mt-0.5">
                  {messages.settings.backup.description}
                </p>
              </div>

              {/* 3-2-1 Reminder Card */}
              <div className="p-4 bg-tv-sheet border-l-4 border-l-tv-marigold border border-tv-rule rounded flex items-start gap-3">
                <Database className="w-5 h-5 text-tv-marigold shrink-0 mt-0.5" />
                <div className="text-xs text-tv-slate leading-relaxed">
                  <strong className="text-tv-ink font-semibold">3-2-1 Backup Rule: </strong>
                  Keep one more copy of anything irreplaceable: maintain 3 copies of your important data, across 2 different storage media, with at least 1 off-site copy.
                </div>
              </div>

              {/* Tier 1 Redundant Copy & Mirrors (T1-3) */}
              {FEATURES.ENABLE_MIRRORS && (
                <MirrorsCard showNotice={showNotice} />
              )}

              {/* Tier 1 File Health Card (Continuous Integrity Checks) */}
              {FEATURES.ENABLE_INTEGRITY_CHECK && (
                <FileHealthCard showNotice={showNotice} />
              )}

              {/* Tier 1 Index Protection Card */}
              {FEATURES.ENABLE_SELF_HEALING_INDEX && (
                <IndexProtectionCard showNotice={showNotice} />
              )}
            </section>
          )}

          {/* ACTIVITY TAB (T1-4) */}
          {activeTab === "activity" && FEATURES.ENABLE_ACTIVITY_LOG && (
            <section aria-labelledby="activity-heading" className="space-y-6">
              <ActivityLogPanel showNotice={showNotice} />
            </section>
          )}

          {/* APPEARANCE TAB */}
          {activeTab === "appearance" && (
            <section aria-labelledby="appearance-heading" className="space-y-6">
              <div>
                <h2 id="appearance-heading" className="text-sm font-semibold text-tv-ink">
                  {messages.settings.appearance.heading}
                </h2>
                <p className="text-xs text-tv-slate mt-0.5">
                  {messages.settings.appearance.description}
                </p>
              </div>

              <div className="bg-tv-sheet border border-tv-rule rounded divide-y divide-tv-rule text-xs">
                {/* Theme Selector */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">{messages.settings.appearance.theme}</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">Select interface color scheme</div>
                  </div>
                  <select
                    value={preferences.theme}
                    onChange={(e) => handlePreferenceChange("theme", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="system">System Default</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </select>
                </div>

                {/* Density Selector */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">{messages.settings.appearance.density}</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">Row height and interface spacing</div>
                  </div>
                  <select
                    value={preferences.density}
                    onChange={(e) => handlePreferenceChange("density", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="compact">Compact (40px row)</option>
                    <option value="comfortable">Comfortable (48px row)</option>
                  </select>
                </div>

                {/* Default View */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">{messages.settings.appearance.defaultView}</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">Initial layout when opening folders</div>
                  </div>
                  <select
                    value={preferences.defaultView}
                    onChange={(e) => handlePreferenceChange("defaultView", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="list">List View</option>
                    <option value="grid">Grid View</option>
                  </select>
                </div>

                {/* Date Format */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">{messages.settings.appearance.dateFormat}</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">Display style for dates across the app</div>
                  </div>
                  <select
                    value={preferences.dateFormat}
                    onChange={(e) => handlePreferenceChange("dateFormat", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink font-mono"
                  >
                    <option value="MMM D, YYYY">MMM D, YYYY (e.g. Nov 20, 2026)</option>
                    <option value="DD/MM/YYYY">DD/MM/YYYY (e.g. 20/11/2026)</option>
                    <option value="YYYY-MM-DD">YYYY-MM-DD (e.g. 2026-11-20)</option>
                  </select>
                </div>

                {/* Reduced Motion */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">{messages.settings.appearance.reduceMotion}</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">Minimize animations and transitions</div>
                  </div>
                  <select
                    value={preferences.reduceMotion}
                    onChange={(e) => handlePreferenceChange("reduceMotion", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="system">Follow System</option>
                    <option value="on">Always Reduced</option>
                    <option value="off">Animations Enabled</option>
                  </select>
                </div>

                {/* 5x Slow Motion (Dev Review Toggle) */}
                {import.meta.env.DEV && (
                  <div className="p-4 flex items-center justify-between border-t border-tv-rule">
                    <div>
                      <div className="font-medium text-tv-ink">Slow motion (5x)</div>
                      <div className="text-[11px] text-tv-slate mt-0.5">Development review mode: slows all durations and springs by 5x</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={isSlowMotion}
                      onChange={(e) => slowMotionStore.set(e.target.checked)}
                      className="w-4 h-4 rounded border-tv-rule text-tv-ink focus:ring-0 cursor-pointer accent-tv-ink"
                    />
                  </div>
                )}

                {/* Open Items Interaction Mode */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">Open items with</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">
                      Choose single-click navigation (OneDrive style) or double-click (Google Drive style)
                    </div>
                  </div>
                  <select
                    value={preferences.openMode || "single"}
                    onChange={(e) => handlePreferenceChange("openMode", e.target.value)}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="single">Single click (default)</option>
                    <option value="double">Double click (Google Drive style)</option>
                  </select>
                </div>

                {/* Remember folder listings on this device */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">Remember folder listings on this device</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">
                      Persists directory metadata in local IndexedDB for instant offline opening
                    </div>
                  </div>
                  <select
                    value={preferences.rememberFolderListings !== false ? "on" : "off"}
                    onChange={(e) => handlePreferenceChange("rememberFolderListings", e.target.value === "on")}
                    className="h-8 px-2.5 text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink"
                  >
                    <option value="on">Enabled (recommended)</option>
                    <option value="off">Disabled</option>
                  </select>
                </div>
              </div>
            </section>
          )}

          {/* DEVICES TAB */}
          {activeTab === "devices" && (
            <section aria-labelledby="devices-heading" className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 id="devices-heading" className="text-sm font-semibold text-tv-ink">
                    {messages.settings.devices.heading}
                  </h2>
                  <p className="text-xs text-tv-slate mt-0.5">
                    {messages.settings.devices.description}
                  </p>
                </div>
                {FEATURES.ENABLE_MOBILE_DEVICES_SYNC && (
                  <button
                    type="button"
                    onClick={loadConnectedDevices}
                    disabled={isDevicesLoading}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs border border-tv-rule text-tv-slate hover:text-tv-ink rounded"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isDevicesLoading ? "animate-spin" : ""}`} />
                    <span>Refresh</span>
                  </button>
                )}
              </div>

              <div className="bg-tv-sheet border border-tv-rule rounded p-5 space-y-4">
                <div className="flex items-center gap-3">
                  <Smartphone className="w-5 h-5 text-tv-slate" />
                  <div>
                    <div className="text-xs font-medium text-tv-ink">Mobile App Synchronization</div>
                    <div className="text-[11px] text-tv-slate mt-0.5">
                      Sync Android camera rolls directly to your private Telegram storage using SHA-256 deduplication.
                    </div>
                  </div>
                </div>

                {FEATURES.ENABLE_MOBILE_DEVICES_SYNC ? (
                  isDevicesLoading ? (
                    <div className="p-4 bg-tv-fog/50 border border-tv-rule rounded text-xs text-tv-slate">
                      Loading connected Android devices...
                    </div>
                  ) : devices.length === 0 ? (
                    <div className="p-4 bg-tv-fog/50 border border-tv-rule rounded text-xs text-tv-slate leading-relaxed">
                      No mobile devices paired yet. Sign in using the{" "}
                      <span className="font-medium text-tv-ink">TeleVault Android app</span> with your backend URL and Telegram account to start automatic camera roll backup.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {devices.map((dev) => (
                        <div
                          key={dev.id}
                          className="p-3.5 bg-tv-fog/50 border border-tv-rule rounded flex items-center justify-between text-xs"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Smartphone className="w-4 h-4 text-tv-slate shrink-0" />
                            <div className="min-w-0">
                              <div className="font-medium text-tv-ink flex items-center gap-2 flex-wrap">
                                <span className="truncate">{dev.name || dev.model}</span>
                                <span className="px-1.5 py-0.2 text-[10px] font-medium bg-tv-ink text-tv-sheet rounded uppercase">
                                  {dev.platform || "android"}
                                </span>
                                <span
                                  className={`px-1.5 py-0.2 text-[10px] rounded border ${
                                    dev.auto_backup_enabled
                                      ? "border-emerald-300 text-emerald-700 bg-emerald-50"
                                      : "border-tv-rule text-tv-slate"
                                  }`}
                                >
                                  {dev.auto_backup_enabled ? "Auto-Backup ON" : "Auto-Backup Paused"}
                                </span>
                              </div>
                              <div className="text-[11px] text-tv-slate mt-0.5">
                                {dev.last_sync_at
                                  ? `Last synced ${formatDateWithPref(dev.last_sync_at, preferences.dateFormat)}`
                                  : "Connected • Waiting for first sync"}
                                {typeof dev.pending_sync_count === "number" && dev.pending_sync_count > 0
                                  ? ` • ${dev.pending_sync_count} pending items`
                                  : ""}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={disconnectingDeviceId === dev.id}
                            onClick={() => handleDisconnectDevice(dev.id)}
                            className="ml-3 px-2.5 py-1 text-[11px] border border-tv-rule text-red-600 hover:bg-red-50 rounded disabled:opacity-50 shrink-0"
                          >
                            {disconnectingDeviceId === dev.id ? "Removing..." : "Disconnect"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                  <div className="p-4 bg-tv-fog/50 border border-tv-rule rounded text-xs text-tv-slate leading-relaxed">
                    Mobile client synchronization API is documented in{" "}
                    <code className="font-mono text-tv-ink">docs/BACKEND_GAPS.md</code> under endpoint{" "}
                    <code className="font-mono text-tv-ink">GET /api/devices</code>.
                  </div>
                )}
              </div>
            </section>
          )}

          {/* DANGER ZONE TAB */}
          {activeTab === "dangerZone" && (
            <section aria-labelledby="danger-heading" className="space-y-6">
              <div>
                <h2 id="danger-heading" className="text-sm font-semibold text-tv-fault">
                  {messages.settings.dangerZone.heading}
                </h2>
                <p className="text-xs text-tv-slate mt-0.5">
                  {messages.settings.dangerZone.description}
                </p>
              </div>

              <div className="bg-tv-sheet border border-tv-fault/30 rounded divide-y divide-tv-rule text-xs">
                {/* Sign Out Everywhere */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-ink">
                      {messages.settings.dangerZone.signOutEverywhere}
                    </div>
                    <div className="text-[11px] text-tv-slate mt-0.5">
                      Revoke all active web and mobile sessions
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSignOutEverywhere}
                    className="px-3 py-1.5 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog"
                  >
                    Sign Out All
                  </button>
                </div>

                {/* Delete All Data */}
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-tv-fault">
                      {messages.settings.dangerZone.deleteAllData}
                    </div>
                    <div className="text-[11px] text-tv-slate mt-0.5">
                      Permanently wipe all files, folders, and indices
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDeleteAllData}
                    className="px-3 py-1.5 bg-tv-fault text-white rounded text-xs font-medium hover:opacity-90"
                  >
                    {messages.settings.dangerZone.deleteAllData}
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Import Wizard Dialog */}
      <ImportWizard
        isOpen={showImportWizard}
        onClose={() => setShowImportWizard(false)}
        onImportComplete={loadImportSources}
      />
    </div>
  );
}


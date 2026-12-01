import React, { useState, useEffect, useRef } from "react";
import {
  X,
  ArrowLeft,
  ChevronRight,
  Folder,
  Image,
  Video,
  Music,
  FileText,
  Mic,
  HardDrive,
  RefreshCw,
  Pause,
  Play,
  Check,
  AlertCircle,
  ExternalLink,
  Sparkles,
  Search,
} from "lucide-react";
import { importApi } from "../lib/api";
import { formatBytes } from "../lib/formatters";
import { SyncPanel } from "./sync-panel";

export function ImportWizard({ isOpen, onClose, onImportComplete, initialChannelId = null }) {
  const [step, setStep] = useState(1); // 1: Select Channel, 2: Scan Preview, 3: Options, 4: Progress
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Step 1: Channels
  const [channels, setChannels] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState(null);
  const [connectedSource, setConnectedSource] = useState(null);

  // Step 2: Scan preview data
  const [scanData, setScanData] = useState(null);

  // Step 3: Options
  const [destination, setDestination] = useState("by_year_month"); // "by_year_month", "by_year", "single_folder"
  const [includeTypes, setIncludeTypes] = useState({
    photos: true,
    videos: true,
    audio: true,
    documents: true,
    voice_notes: true,
  });
  const [useCaptionAsName, setUseCaptionAsName] = useState(false);
  const [skipExisting, setSkipExisting] = useState(true);
  const [autoSync, setAutoSync] = useState("off");

  // Step 4: Import Job progress
  const [jobId, setJobId] = useState(null);
  const [jobProgress, setJobProgress] = useState(null);
  const pollTimerRef = useRef(null);

  // Load channels on mount
  useEffect(() => {
    if (isOpen) {
      loadChannels();
    } else {
      resetState();
    }
  }, [isOpen]);

  const resetState = () => {
    setStep(1);
    setLoading(false);
    setError(null);
    setSelectedChannel(null);
    setConnectedSource(null);
    setScanData(null);
    setJobId(null);
    setJobProgress(null);
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
  };

  const loadChannels = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await importApi.getChannels();
      setChannels(res || []);
      if (initialChannelId) {
        const found = (res || []).find((c) => c.id === initialChannelId);
        if (found) {
          handleSelectChannel(found);
        }
      }
    } catch (err) {
      setError(err.message || "Failed to load Telegram channels");
    } finally {
      setLoading(false);
    }
  };

  const handleSelectChannel = async (channel) => {
    try {
      setSelectedChannel(channel);
      setLoading(true);
      setError(null);

      // Connect source
      const source = await importApi.connectChannel(channel.id);
      setConnectedSource(source);

      // Transition to Step 2: Scan
      setStep(2);
      await runScan(source.id);
    } catch (err) {
      setError(err.message || "Failed to connect channel");
    } finally {
      setLoading(false);
    }
  };

  const runScan = async (sourceId) => {
    try {
      setLoading(true);
      setError(null);
      const preview = await importApi.startScan(sourceId, false);
      setScanData(preview);
    } catch (err) {
      setError(err.message || "Scan failed. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleStartImport = async () => {
    if (!connectedSource) return;
    try {
      setLoading(true);
      setError(null);

      const typesList = Object.entries(includeTypes)
        .filter(([_, included]) => included)
        .map(([k]) => k);

      const res = await importApi.startImport(connectedSource.id, {
        destination,
        include_types: typesList.length === 5 ? null : typesList,
        skip_existing: skipExisting,
        use_caption_as_name: useCaptionAsName,
        auto_sync: autoSync,
      });

      setJobId(res.job_id);
      setJobProgress(res);
      setStep(4);
      startPolling(res.job_id);
    } catch (err) {
      setError(err.message || "Failed to start import");
    } finally {
      setLoading(false);
    }
  };

  const startPolling = (id) => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    pollTimerRef.current = setInterval(async () => {
      try {
        const progress = await importApi.getJobProgress(id);
        setJobProgress(progress);
        if (progress.status === "completed" || progress.status === "failed" || progress.status === "cancelled") {
          clearInterval(pollTimerRef.current);
          if (progress.status === "completed") {
            onImportComplete?.();
          }
        }
      } catch (e) {
        console.error("Poll progress error:", e);
      }
    }, 1000);
  };

  const handlePause = async () => {
    if (!jobId) return;
    try {
      await importApi.pauseJob(jobId);
      setJobProgress((prev) => (prev ? { ...prev, status: "paused" } : null));
    } catch (e) {
      console.error(e);
    }
  };

  const handleResume = async () => {
    if (!jobId) return;
    try {
      await importApi.resumeJob(jobId);
      setJobProgress((prev) => (prev ? { ...prev, status: "running" } : null));
    } catch (e) {
      console.error(e);
    }
  };

  const handleCancel = async () => {
    if (!jobId) return;
    try {
      await importApi.cancelJob(jobId);
      setJobProgress((prev) => (prev ? { ...prev, status: "cancelled" } : null));
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    } catch (e) {
      console.error(e);
    }
  };

  if (!isOpen) return null;

  const filteredChannels = channels.filter(
    (c) =>
      c.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (c.username && c.username.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fade-in">
      <div className="w-full max-w-2xl bg-sheet border border-rule rounded-xl shadow-2xl flex flex-col overflow-hidden max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-rule flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            {step > 1 && step < 4 && (
              <button
                type="button"
                onClick={() => setStep((s) => s - 1)}
                className="p-1 hover:bg-fog rounded text-slate hover:text-ink transition-colors"
                title="Back"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div>
              <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
                <span>Import Telegram Channel Content</span>
                <span className="text-[10px] font-normal px-2 py-0.5 rounded-full bg-fog text-slate border border-rule">
                  Step {step} of 4
                </span>
              </h2>
              <p className="text-xs text-slate mt-0.5">
                {step === 1 && "Select the channel, group, or Saved Messages to index."}
                {step === 2 && "Review scanned media items before starting import."}
                {step === 3 && "Configure destination folder and naming preferences."}
                {step === 4 && "Indexing media files directly without re-uploading."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-fog rounded text-slate hover:text-ink transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Area */}
        <div className="p-6 overflow-y-auto flex-1 text-xs">
          {error && (
            <div className="mb-4 p-3 rounded-lg bg-fault/10 border border-fault/20 text-fault flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">{error}</div>
            </div>
          )}

          {/* STEP 1: Select Channel */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate" />
                <input
                  type="text"
                  placeholder="Search channels and groups..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full h-9 pl-9 pr-4 bg-fog border border-rule rounded-lg text-ink placeholder:text-slate text-xs focus:outline-none focus:border-ink transition-colors"
                />
              </div>

              {loading ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate">
                  <RefreshCw className="w-5 h-5 animate-spin text-ink" />
                  <span>Loading Telegram dialogs...</span>
                </div>
              ) : filteredChannels.length === 0 ? (
                <div className="py-12 text-center text-slate">
                  No channels or groups found matching your search.
                </div>
              ) : (
                <div className="divide-y divide-rule border border-rule rounded-lg overflow-hidden max-h-96 overflow-y-auto">
                  {filteredChannels.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => handleSelectChannel(c)}
                      className="p-3.5 flex items-center justify-between hover:bg-fog/60 cursor-pointer transition-colors group"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-fog border border-rule flex items-center justify-center text-ink font-medium shrink-0">
                          {c.type === "saved_messages" ? (
                            <HardDrive className="w-4 h-4 text-ink" />
                          ) : (
                            c.title.slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-ink truncate text-xs">{c.title}</span>
                            {c.is_connected && (
                              <span className="text-[10px] px-1.5 py-0.2 rounded bg-fog border border-rule text-slate">
                                Connected
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate truncate flex items-center gap-2 mt-0.5">
                            {c.username ? `@${c.username}` : c.type}
                            {c.participants_count && c.type !== "saved_messages" && (
                              <span>• {c.participants_count.toLocaleString()} members</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate group-hover:text-ink transition-transform group-hover:translate-x-0.5" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* STEP 2: Scan Preview */}
          {step === 2 && (
            <div className="space-y-5">
              {loading || !scanData ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate">
                  <RefreshCw className="w-6 h-6 animate-spin text-ink" />
                  <div className="text-center">
                    <p className="font-medium text-ink text-sm">Scanning channel history...</p>
                    <p className="text-slate text-xs mt-1">
                      Reading messages from newest to oldest. No files are downloaded.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {/* Top Stats Banner */}
                  <div className="grid grid-cols-3 gap-3 p-4 rounded-xl bg-fog border border-rule">
                    <div>
                      <span className="text-slate text-[11px] block">Media Items</span>
                      <span className="text-lg font-bold text-ink tabular-nums">
                        {scanData.total_media.toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate text-[11px] block">Total Size</span>
                      <span className="text-lg font-bold text-ink tabular-nums">
                        {formatBytes(scanData.total_bytes)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate text-[11px] block">Already Indexed</span>
                      <span className="text-lg font-bold text-slate tabular-nums">
                        {scanData.already_indexed_count.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {/* Category Breakdown Table */}
                  <div className="border border-rule rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 bg-fog/60 border-b border-rule font-semibold text-ink flex justify-between">
                      <span>Media Category</span>
                      <span>Count & Volume</span>
                    </div>
                    <div className="divide-y divide-rule text-xs">
                      {Object.entries(scanData.categories).map(([cat, item]) => {
                        const iconMap = {
                          photos: <Image className="w-4 h-4 text-emerald-500" />,
                          videos: <Video className="w-4 h-4 text-sky-500" />,
                          audio: <Music className="w-4 h-4 text-violet-500" />,
                          documents: <FileText className="w-4 h-4 text-amber-500" />,
                          voice_notes: <Mic className="w-4 h-4 text-rose-500" />,
                          other: <Folder className="w-4 h-4 text-slate" />,
                        };
                        return (
                          <div key={cat} className="px-4 py-2.5 flex items-center justify-between">
                            <div className="flex items-center gap-2.5 capitalize font-medium text-ink">
                              {iconMap[cat] || <Folder className="w-4 h-4 text-slate" />}
                              <span>{cat.replace("_", " ")}</span>
                            </div>
                            <div className="flex items-center gap-4 text-slate tabular-nums">
                              <span>{item.count.toLocaleString()} items</span>
                              <span className="font-medium text-ink w-16 text-right">
                                {formatBytes(item.bytes)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Summary notes */}
                  <div className="text-[11px] text-slate space-y-1">
                    <p>• Scanned {scanData.total_messages.toLocaleString()} messages in total.</p>
                    <p>• {scanData.non_media_count.toLocaleString()} text-only or system messages skipped.</p>
                    {scanData.oldest_date && scanData.newest_date && (
                      <p>
                        • Date range: {new Date(scanData.oldest_date).toLocaleDateString()} to{" "}
                        {new Date(scanData.newest_date).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* STEP 3: Options */}
          {step === 3 && (
            <div className="space-y-6">
              {/* Destination layout */}
              <div>
                <label className="block text-xs font-semibold text-ink mb-2">Folder Organization</label>
                <div className="grid grid-cols-3 gap-3">
                  {[
                    { id: "by_year_month", title: "Year & Month", desc: "Folder/YYYY/MM" },
                    { id: "by_year", title: "Yearly", desc: "Folder/YYYY" },
                    { id: "single_folder", title: "Single Folder", desc: "All in one folder" },
                  ].map((opt) => (
                    <div
                      key={opt.id}
                      onClick={() => setDestination(opt.id)}
                      className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                        destination === opt.id
                          ? "bg-fog border-ink text-ink"
                          : "border-rule hover:bg-fog/50 text-slate"
                      }`}
                    >
                      <span className="block font-medium text-ink text-xs">{opt.title}</span>
                      <span className="text-[10px] text-slate mt-0.5 block">{opt.desc}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Include Types */}
              <div>
                <label className="block text-xs font-semibold text-ink mb-2">Media Types to Import</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {Object.entries(includeTypes).map(([key, val]) => (
                    <label
                      key={key}
                      className="flex items-center gap-2 p-2.5 rounded-lg border border-rule hover:bg-fog cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={val}
                        onChange={(e) =>
                          setIncludeTypes((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="w-4 h-4 rounded text-ink accent-ink"
                      />
                      <span className="capitalize text-xs text-ink font-medium">
                        {key.replace("_", " ")}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Additional Options */}
              <div className="space-y-3 pt-2 border-t border-rule">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={useCaptionAsName}
                    onChange={(e) => setUseCaptionAsName(e.target.checked)}
                    className="w-4 h-4 rounded text-ink accent-ink mt-0.5"
                  />
                  <div>
                    <span className="text-xs font-medium text-ink block">
                      Use message caption as filename
                    </span>
                    <span className="text-[11px] text-slate block mt-0.5">
                      Uses the first line of the message text if present instead of Telegram date format.
                    </span>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipExisting}
                    onChange={(e) => setSkipExisting(e.target.checked)}
                    className="w-4 h-4 rounded text-ink accent-ink mt-0.5"
                  />
                  <div>
                    <span className="text-xs font-medium text-ink block">
                      Skip already indexed files
                    </span>
                    <span className="text-[11px] text-slate block mt-0.5">
                      Prevents duplicate entries if you have already imported this channel before.
                    </span>
                  </div>
                </label>

                {/* Auto-Sync dropdown */}
                <div className="pt-2 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-ink block">Automatic Channel Sync</span>
                    <span className="text-[11px] text-slate">Periodically check for newly posted files</span>
                  </div>
                  <select
                    value={autoSync}
                    onChange={(e) => setAutoSync(e.target.value)}
                    className="h-8 px-2.5 bg-fog border border-rule rounded-lg text-xs text-ink focus:outline-none"
                  >
                    <option value="off">Off (Manual only)</option>
                    <option value="15m">Every 15 minutes</option>
                    <option value="1h">Every 1 hour</option>
                    <option value="1d">Every 1 day</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: Live Progress via Embedded SyncPanel */}
          {step === 4 && (
            <div className="py-2">
              <SyncPanel isEmbedded={true} embeddedJobId={jobId} onClose={onClose} />
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="px-6 py-4 border-t border-rule flex items-center justify-between shrink-0 bg-fog/30">
          <button
            type="button"
            onClick={onClose}
            className="px-4 h-9 border border-rule rounded-lg hover:bg-fog text-xs font-medium text-ink transition-colors"
          >
            {step === 4 && jobProgress?.status === "completed" ? "Close" : "Cancel"}
          </button>

          <div className="flex items-center gap-2">
            {step === 2 && scanData && (
              <button
                type="button"
                onClick={() => setStep(3)}
                className="px-4 h-9 bg-ink text-sheet rounded-lg text-xs font-medium hover:opacity-90 transition-opacity flex items-center gap-1.5"
              >
                <span>Continue to Options</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                onClick={handleStartImport}
                disabled={loading}
                className="px-5 h-9 bg-ink text-sheet rounded-lg text-xs font-medium hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-50"
              >
                {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Start Import</span>
              </button>
            )}

            {step === 4 && jobProgress?.status === "completed" && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  window.location.href = "/";
                }}
                className="px-5 h-9 bg-ink text-sheet rounded-lg text-xs font-medium hover:opacity-90 transition-opacity flex items-center gap-1.5"
              >
                <span>Show in Drive</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


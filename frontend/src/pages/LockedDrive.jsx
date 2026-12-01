import React, { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  Lock,
  Unlock,
  Shield,
  Key,
  FolderPlus,
  UploadCloud,
  Search,
  Download,
  Trash2,
  Eye,
  RefreshCw,
  Folder as FolderIcon,
  ChevronRight,
  AlertTriangle,
  X,
  CheckCircle,
  FileText,
  Clock,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { lockedStore } from "../lib/lockedStore";
import { lockedApi, uploadsApi, driveApi, getToken } from "../lib/api";
import {
  encryptFileToTVL1,
  decryptTVL1Blob,
  encryptMetadata,
  createUuidBytes,
  bytesToHex,
} from "../lib/lockedCrypto";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { LockedFolderSetupModal } from "../components/LockedFolderSetupModal";

export default function LockedDrive() {
  const { folderId = null } = useParams();
  const navigate = useNavigate();

  // Locked store state
  const [storeState, setStoreState] = useState({
    isUnlocked: lockedStore.isUnlocked,
    autoLockMinutes: lockedStore.autoLockMinutes,
    vaultParams: lockedStore.vaultParams,
  });

  const [vaultStatus, setVaultStatus] = useState(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);
  const [showSetupModal, setShowSetupModal] = useState(false);

  // Unlock state
  const [passphrase, setPassphrase] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Drive contents
  const [rawFiles, setRawFiles] = useState([]);
  const [decryptedItems, setDecryptedItems] = useState([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Upload state
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null); // { name, percent, current, total }
  const fileInputRef = useRef(null);

  // Folder creation modal
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);

  // Preview modal
  const [previewItem, setPreviewItem] = useState(null); // { name, mimeType, blobUrl }

  // Subscribe to in-memory store
  useEffect(() => {
    return lockedStore.subscribe((next) => {
      setStoreState({ ...next });
    });
  }, []);

  // Fetch vault status from server
  const loadStatus = useCallback(async () => {
    try {
      setIsLoadingStatus(true);
      const res = await lockedApi.getStatus();
      setVaultStatus(res);
      if (res.is_configured) {
        const params = await lockedApi.getParams();
        lockedStore.setVaultParams({ ...params, vault_id: res.vault_id });
      }
    } catch (err) {
      console.error("Failed to load locked vault status:", err);
    } finally {
      setIsLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  // Load and decrypt files once unlocked
  const loadAndDecryptFiles = useCallback(async () => {
    if (!lockedStore.isUnlocked) return;

    try {
      setIsLoadingFiles(true);
      const res = await lockedApi.listFiles(folderId);
      const files = res.files || [];
      const folders = res.folders || [];
      setRawFiles(files);

      const decrypted = [];

      // Decrypt folders
      for (const f of folders) {
        let meta = {};
        if (f.encrypted_meta) {
          try {
            meta = await lockedStore.decryptFileMetadata(f.encrypted_meta);
          } catch (e) {
            console.error("Failed to decrypt folder metadata:", e);
          }
        }
        decrypted.push({
          id: f.id,
          name: meta.name || f.name || "Untitled Folder",
          isFolder: true,
          size: 0,
          mimeType: "folder",
          createdAt: f.created_at,
          rawItem: f,
        });
      }

      // Decrypt files
      for (const file of files) {
        let meta = {};
        if (file.encrypted_meta) {
          try {
            meta = await lockedStore.decryptFileMetadata(file.encrypted_meta);
          } catch (e) {
            console.error("Failed to decrypt file metadata:", e);
          }
        }
        decrypted.push({
          id: file.id,
          name: meta.name || file.name || "Encrypted File",
          isFolder: false,
          size: meta.size || file.size || 0,
          mimeType: meta.mime_type || "application/octet-stream",
          createdAt: meta.created_at || file.created_at,
          rawItem: file,
        });
      }

      setDecryptedItems(decrypted);
    } catch (err) {
      console.error("Failed to load locked files:", err);
    } finally {
      setIsLoadingFiles(false);
    }
  }, [folderId]);

  useEffect(() => {
    if (storeState.isUnlocked) {
      loadAndDecryptFiles();
    }
  }, [storeState.isUnlocked, loadAndDecryptFiles]);

  // Handle Unlock Submit
  const handleUnlock = async (e) => {
    if (e) e.preventDefault();
    setIsUnlocking(true);
    setUnlockError("");

    try {
      if (useRecovery) {
        await lockedStore.unlockWithRecoveryKey(recoveryKey.trim());
        await lockedApi.logAuditEvent("recovery_used");
      } else {
        await lockedStore.unlockWithPassphrase(passphrase);
        await lockedApi.logAuditEvent("unlock");
      }
      setPassphrase("");
      setRecoveryKey("");
    } catch (err) {
      setUnlockError(err.message || "Failed to unlock vault.");
      await lockedApi.logAuditEvent("unlock_failed", { reason: err.message });
    } finally {
      setIsUnlocking(false);
    }
  };

  // Lock Now
  const handleLockNow = () => {
    lockedStore.lock("user_manual");
    setDecryptedItems([]);
    setPreviewItem(null);
  };

  // Handle Create Encrypted Folder
  const handleCreateFolder = async (e) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;

    setIsCreatingFolder(true);
    try {
      const meta = {
        name: newFolderName.trim(),
        created_at: new Date().toISOString(),
      };
      const encryptedMeta = await encryptMetadata(meta, lockedStore.subkeys.metadataKey);

      await lockedApi.createFolder(newFolderName.trim(), encryptedMeta, folderId);
      setShowFolderModal(false);
      setNewFolderName("");
      loadAndDecryptFiles();
    } catch (err) {
      alert("Failed to create folder: " + err.message);
    } finally {
      setIsCreatingFolder(false);
    }
  };

  // Upload handler with client-side TVL1 chunked encryption
  const handleFileUpload = async (e) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (!selectedFiles.length) return;

    setIsUploading(true);

    try {
      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        setUploadProgress({
          name: file.name,
          percent: 0,
          current: i + 1,
          total: selectedFiles.length,
        });

        // 1. Encrypt file in browser with TVL1 format
        const encryptedBlob = await encryptFileToTVL1(
          file,
          lockedStore.subkeys.contentKey,
          (pct) => {
            setUploadProgress((prev) => ({ ...prev, percent: Math.round(pct * 0.4) }));
          }
        );

        // 2. Encrypt metadata
        const meta = {
          name: file.name,
          size: file.size,
          mime_type: file.type || "application/octet-stream",
          created_at: new Date().toISOString(),
        };
        const encryptedMeta = await encryptMetadata(meta, lockedStore.subkeys.metadataKey);

        // 3. Init upload with X-TV-Encrypted: v1
        const opaqueId = bytesToHex(createUuidBytes());
        const opaqueName = `locked-${opaqueId}.bin`;

        const initRes = await uploadsApi.initUpload({
          filename: opaqueName,
          size: encryptedBlob.size,
          mime_type: "application/octet-stream",
          folder_id: folderId,
          is_locked: true,
          vault_id: storeState.vaultParams?.vault_id,
          opaque_name: opaqueName,
          encrypted_meta: encryptedMeta,
        });

        const uploadId = initRes.upload_id;
        const chunkSize = 4 * 1024 * 1024; // 4 MiB
        const totalChunks = Math.ceil(encryptedBlob.size / chunkSize);

        // 4. Upload encrypted chunks
        for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
          const start = chunkIdx * chunkSize;
          const end = Math.min(start + chunkSize, encryptedBlob.size);
          const chunkBlob = encryptedBlob.slice(start, end);

          await uploadsApi.uploadChunk(uploadId, chunkIdx, chunkBlob, {
            "X-TV-Encrypted": "v1",
          });

          const uploadPercent = 40 + Math.round(((chunkIdx + 1) / totalChunks) * 55);
          setUploadProgress((prev) => ({ ...prev, percent: uploadPercent }));
        }

        // 5. Complete upload
        await uploadsApi.completeUpload(uploadId);
        setUploadProgress((prev) => ({ ...prev, percent: 100 }));
      }

      await loadAndDecryptFiles();
    } catch (err) {
      alert("Error during encrypted upload: " + err.message);
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  // Download & Decrypt File
  const handleDownload = async (item) => {
    try {
      const token = getToken();
      const res = await fetch(`/api/files/${item.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to download encrypted file");

      const encryptedBlob = await res.blob();
      const decryptedBlob = await decryptTVL1Blob(
        encryptedBlob,
        lockedStore.subkeys.contentKey
      );

      const blobWithMime = new Blob([decryptedBlob], { type: item.mimeType });
      const url = URL.createObjectURL(blobWithMime);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert("Decryption failed: " + err.message);
    }
  };

  // Preview File (images/documents)
  const handlePreview = async (item) => {
    try {
      const token = getToken();
      const res = await fetch(`/api/files/${item.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to download file");

      const encryptedBlob = await res.blob();
      const decryptedBlob = await decryptTVL1Blob(
        encryptedBlob,
        lockedStore.subkeys.contentKey
      );

      const blobWithMime = new Blob([decryptedBlob], { type: item.mimeType });
      const rawUrl = URL.createObjectURL(blobWithMime);
      // Track in store so auto-lock revokes it instantly
      const trackedUrl = lockedStore.trackBlobUrl(rawUrl);

      setPreviewItem({
        name: item.name,
        mimeType: item.mimeType,
        blobUrl: trackedUrl,
      });
    } catch (err) {
      alert("Failed to preview: " + err.message);
    }
  };

  // Delete item
  const handleDelete = async (item) => {
    if (!window.confirm(`Are you sure you want to delete "${item.name}"?`)) return;
    try {
      if (item.isFolder) {
        await driveApi.deleteFolder(item.id);
      } else {
        await driveApi.deleteFile(item.id);
      }
      loadAndDecryptFiles();
    } catch (err) {
      alert("Failed to delete item: " + err.message);
    }
  };

  // Filtered files by client-side in-memory search
  const filteredItems = decryptedItems.filter((item) =>
    item.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <AppShell activeNav="/locked">
      <div className="flex-1 flex flex-col min-h-full">
        {/* Loading Initial Vault Status */}
        {isLoadingStatus ? (
          <div className="flex-1 flex items-center justify-center p-12 text-tv-slate text-xs">
            <RefreshCw className="w-5 h-5 animate-spin text-tv-ink mr-2" />
            <span>Loading Locked Folder...</span>
          </div>
        ) : !vaultStatus?.is_configured ? (
          /* NOT CONFIGURED HERO SCREEN */
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full p-8 bg-tv-sheet border border-tv-rule rounded-2xl shadow-sm text-center space-y-5">
              <div className="w-14 h-14 rounded-2xl bg-tv-marigold/10 border border-tv-marigold/20 flex items-center justify-center mx-auto text-tv-marigold">
                <Lock className="w-7 h-7 text-tv-ink" />
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-tv-ink">
                  Locked Folder (Zero-Knowledge)
                </h2>
                <p className="text-xs text-tv-slate leading-relaxed">
                  Protect your most sensitive files with end-to-end client-side encryption.
                  Your files are encrypted in your browser before upload, and decrypted only when unlocked with your master passphrase.
                </p>
              </div>

              <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded-xl text-left space-y-2 text-[11px] text-tv-slate">
                <div className="flex items-center gap-2 text-tv-ink font-medium">
                  <Shield className="w-3.5 h-3.5 text-emerald-500" />
                  <span>True Zero-Knowledge Guarantee:</span>
                </div>
                <p>The server and Telegram never see your passphrase, master keys, or original filenames.</p>
              </div>

              <button
                type="button"
                onClick={() => setShowSetupModal(true)}
                className="w-full py-2.5 bg-tv-ink text-tv-sheet rounded-xl text-xs font-medium hover:opacity-90 flex items-center justify-center gap-2 transition-opacity"
              >
                <Lock className="w-4 h-4" />
                <span>Set Up Locked Folder</span>
              </button>
            </div>
          </div>
        ) : !storeState.isUnlocked ? (
          /* LOCKED SCREEN */
          <div className="flex-1 flex items-center justify-center p-6 animate-fadeIn">
            <div className="max-w-md w-full p-8 bg-tv-sheet border border-tv-rule rounded-2xl shadow-xl text-center space-y-6">
              <div className="w-14 h-14 rounded-2xl bg-tv-fog border border-tv-rule flex items-center justify-center mx-auto text-tv-ink shadow-inner">
                <Lock className="w-7 h-7" />
              </div>

              <div className="space-y-1">
                <h2 className="text-base font-semibold text-tv-ink">Locked Folder</h2>
                <p className="text-xs text-tv-slate">
                  Enter your master passphrase to decrypt your files locally.
                </p>
              </div>

              {unlockError && (
                <div className="p-3 bg-tv-fault/10 border border-tv-fault/30 rounded-xl text-tv-fault text-xs flex items-start gap-2 text-left animate-shake">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{unlockError}</span>
                </div>
              )}

              <form onSubmit={handleUnlock} className="space-y-4 text-left">
                {!useRecovery ? (
                  <div>
                    <label className="block text-xs font-medium text-tv-ink mb-1.5">
                      Master Passphrase
                    </label>
                    <input
                      type="password"
                      autoFocus
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="Enter passphrase..."
                      className="w-full h-10 px-3.5 bg-tv-fog border border-tv-rule rounded-xl text-xs text-tv-ink focus:outline-none focus:border-tv-ink"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-tv-ink mb-1.5">
                      256-Bit Emergency Recovery Key
                    </label>
                    <input
                      type="text"
                      autoFocus
                      value={recoveryKey}
                      onChange={(e) => setRecoveryKey(e.target.value)}
                      placeholder="XXXXX-XXXXX-XXXXX-..."
                      className="w-full h-10 px-3.5 bg-tv-fog border border-tv-rule rounded-xl text-xs font-mono text-tv-ink focus:outline-none focus:border-tv-ink"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isUnlocking || (!passphrase && !recoveryKey)}
                  className="w-full h-10 bg-tv-ink text-tv-sheet rounded-xl text-xs font-medium hover:opacity-90 disabled:opacity-40 flex items-center justify-center gap-2 transition-opacity"
                >
                  {isUnlocking ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Deriving KEK & Unwrapping...</span>
                    </>
                  ) : (
                    <>
                      <Unlock className="w-4 h-4" />
                      <span>Unlock Vault</span>
                    </>
                  )}
                </button>
              </form>

              <div className="pt-2 border-t border-tv-rule/60">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery(!useRecovery);
                    setUnlockError("");
                  }}
                  className="text-xs text-tv-slate hover:text-tv-ink underline transition-colors"
                >
                  {useRecovery ? "Use master passphrase instead" : "Use emergency recovery key"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* UNLOCKED DRIVE AREA */
          <div className="flex-1 flex flex-col p-6 space-y-6">
            {/* Top Bar Actions */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-tv-marigold/10 border border-tv-marigold/20 text-tv-marigold">
                  <Unlock className="w-5 h-5 text-tv-ink" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h1 className="text-sm font-semibold text-tv-ink">Locked Folder</h1>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                      Zero-Knowledge
                    </span>
                  </div>
                  <p className="text-[11px] text-tv-slate mt-0.5 flex items-center gap-1.5">
                    <Clock className="w-3 h-3" />
                    <span>Auto-locks after {storeState.autoLockMinutes}m idle</span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <input
                  type="file"
                  multiple
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => setShowFolderModal(true)}
                  className="h-8 px-3 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-sheet text-tv-ink text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>New Folder</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-8 px-3.5 bg-tv-ink text-tv-sheet rounded-lg text-xs font-medium hover:opacity-90 flex items-center gap-1.5 transition-opacity"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  <span>Upload Files</span>
                </button>

                <button
                  type="button"
                  onClick={handleLockNow}
                  className="h-8 px-3 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-fault/10 hover:text-tv-fault hover:border-tv-fault/30 text-tv-slate text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Lock Now</span>
                </button>
              </div>
            </div>

            {/* In-Memory Search & Breadcrumbs */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-1 text-xs text-tv-slate w-full sm:w-auto">
                <Link to="/locked" className="hover:text-tv-ink font-medium">
                  Vault Root
                </Link>
                {folderId && (
                  <>
                    <ChevronRight className="w-3.5 h-3.5 text-tv-slate" />
                    <span className="text-tv-ink font-medium">Subfolder</span>
                  </>
                )}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-tv-slate absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="In-memory search..."
                  className="w-full h-8 pl-8 pr-3 bg-tv-fog border border-tv-rule rounded-lg text-xs text-tv-ink focus:outline-none focus:border-tv-ink"
                />
              </div>
            </div>

            {/* Upload Progress Bar */}
            {isUploading && uploadProgress && (
              <div className="p-3.5 bg-tv-sheet border border-tv-rule rounded-xl space-y-2 shadow-sm animate-pulse">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-tv-ink truncate max-w-md">
                    Encrypting & Uploading: {uploadProgress.name} ({uploadProgress.current}/{uploadProgress.total})
                  </span>
                  <span className="text-tv-slate font-mono">{uploadProgress.percent}%</span>
                </div>
                <div className="h-2 w-full bg-tv-fog rounded-full overflow-hidden">
                  <div
                    className="h-full bg-tv-ink transition-all duration-200"
                    style={{ width: `${uploadProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Content Table */}
            <div className="bg-tv-sheet border border-tv-rule rounded-xl overflow-hidden shadow-sm flex-1">
              {isLoadingFiles ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-tv-slate text-xs">
                  <RefreshCw className="w-5 h-5 animate-spin text-tv-ink" />
                  <span>Decrypting filenames & metadata in memory...</span>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-16 text-center space-y-2 text-xs text-tv-slate">
                  <Lock className="w-8 h-8 mx-auto text-tv-slate/60 stroke-1" />
                  <p className="font-medium text-tv-ink">No encrypted files here yet</p>
                  <p className="text-[11px]">Upload documents or photos to protect them with client-side encryption.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-tv-fog/60 border-b border-tv-rule text-tv-slate select-none">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Name</th>
                        <th className="px-4 py-2.5 font-medium">Size</th>
                        <th className="px-4 py-2.5 font-medium">Date</th>
                        <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-tv-rule">
                      {filteredItems.map((item) => (
                        <tr
                          key={item.id}
                          className="hover:bg-tv-fog/40 transition-colors group cursor-default"
                        >
                          <td className="px-4 py-3 max-w-sm truncate">
                            <div className="flex items-center gap-2.5">
                              {item.isFolder ? (
                                <FolderIcon className="w-4 h-4 text-tv-marigold shrink-0" />
                              ) : (
                                <FileTypeIcon name={item.name} mimeType={item.mimeType} size="sm" />
                              )}
                              {item.isFolder ? (
                                <Link
                                  to={`/locked/${item.id}`}
                                  className="font-medium text-tv-ink hover:underline truncate"
                                >
                                  {item.name}
                                </Link>
                              ) : (
                                <span className="font-medium text-tv-ink truncate">
                                  {item.name}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-tv-slate whitespace-nowrap">
                            {item.isFolder ? "—" : formatBytes(item.size)}
                          </td>
                          <td className="px-4 py-3 text-tv-slate whitespace-nowrap">
                            {formatDateWithPref(item.createdAt, "MMM D, YYYY")}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5 opacity-90 group-hover:opacity-100">
                              {!item.isFolder && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handlePreview(item)}
                                    title="Decrypt & Preview"
                                    className="p-1.5 rounded-lg text-tv-slate hover:text-tv-ink hover:bg-tv-fog transition-colors"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDownload(item)}
                                    title="Decrypt & Download"
                                    className="p-1.5 rounded-lg text-tv-slate hover:text-tv-ink hover:bg-tv-fog transition-colors"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDelete(item)}
                                title="Delete"
                                className="p-1.5 rounded-lg text-tv-slate hover:text-tv-fault hover:bg-tv-fog transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Create Encrypted Folder Modal */}
        {showFolderModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
            <div className="bg-tv-sheet border border-tv-rule rounded-xl shadow-2xl w-full max-w-sm p-5 space-y-4">
              <h3 className="text-xs font-semibold text-tv-ink">New Encrypted Folder</h3>
              <form onSubmit={handleCreateFolder} className="space-y-3">
                <input
                  type="text"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Folder name..."
                  className="w-full h-9 px-3 bg-tv-fog border border-tv-rule rounded-lg text-xs text-tv-ink focus:outline-none focus:border-tv-ink"
                />
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowFolderModal(false)}
                    className="px-3 py-1.5 text-xs text-tv-slate hover:text-tv-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingFolder || !newFolderName.trim()}
                    className="px-4 py-1.5 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40"
                  >
                    {isCreatingFolder ? "Encrypting..." : "Create"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Decrypted Preview Modal */}
        {previewItem && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fadeIn">
            <div className="bg-tv-sheet border border-tv-rule rounded-xl shadow-2xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
              <div className="px-5 py-3 border-b border-tv-rule flex items-center justify-between">
                <span className="text-xs font-semibold text-tv-ink truncate max-w-md">
                  {previewItem.name}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="p-1 rounded text-tv-slate hover:text-tv-ink"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-4 flex-1 overflow-auto flex items-center justify-center bg-tv-fog/30">
                {previewItem.mimeType.startsWith("image/") ? (
                  <img
                    src={previewItem.blobUrl}
                    alt={previewItem.name}
                    className="max-h-[60vh] max-w-full object-contain rounded-lg shadow-sm"
                  />
                ) : (
                  <div className="p-6 text-center text-xs text-tv-slate space-y-2">
                    <FileText className="w-10 h-10 mx-auto text-tv-slate" />
                    <p className="font-medium text-tv-ink">Decrypted In-Memory Preview</p>
                    <p className="text-[11px]">Direct rendering for this file type is supported via download.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Setup Modal */}
        <LockedFolderSetupModal
          isOpen={showSetupModal}
          onClose={() => setShowSetupModal(false)}
          onComplete={() => {
            loadStatus();
          }}
        />
      </div>
    </AppShell>
  );
}

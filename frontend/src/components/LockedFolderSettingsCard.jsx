import React, { useState, useEffect } from "react";
import {
  Lock,
  Shield,
  Key,
  RefreshCw,
  Eye,
  EyeOff,
  CheckCircle,
  AlertTriangle,
  Copy,
  Download,
  Info,
  Clock,
  Laptop,
} from "lucide-react";
import { lockedApi, totpApi } from "../lib/api";
import { lockedStore } from "../lib/lockedStore";
import {
  generateRecoveryKey,
  encodeRecoveryKey,
  deriveKEK,
  wrapKey,
  unwrapKey,
  bytesToHex,
  hexToBytes,
} from "../lib/lockedCrypto";
import { calculatePassphraseStrength } from "../lib/passphraseStrength";
import { LockedFolderSetupModal } from "./LockedFolderSetupModal";

export function LockedFolderSettingsCard({ showNotice }) {
  const [status, setStatus] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showSetupModal, setShowSetupModal] = useState(false);

  // Modals for Change Passphrase & Rotate Recovery
  const [showChangePassModal, setShowChangePassModal] = useState(false);
  const [showRotateRecModal, setShowRotateRecModal] = useState(false);

  // Change Passphrase state
  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmNewPass, setConfirmNewPass] = useState("");
  const [passTotpCode, setPassTotpCode] = useState("");
  const [isChangingPass, setIsChangingPass] = useState(false);
  const [changePassError, setChangePassError] = useState("");

  // Rotate Recovery state
  const [recCurrentPass, setRecCurrentPass] = useState("");
  const [newRecKeyStr, setNewRecKeyStr] = useState("");
  const [newRecKeyBytes, setNewRecKeyBytes] = useState(null);
  const [recTotpCode, setRecTotpCode] = useState("");
  const [recSavedConfirm, setRecSavedConfirm] = useState(false);
  const [isRotatingRec, setIsRotatingRec] = useState(false);
  const [rotateRecError, setRotateRecError] = useState("");

  // Settings state
  const [autoLockMinutes, setAutoLockMinutes] = useState(5);
  const [lockOnTabHidden, setLockOnTabHidden] = useState(false);

  const newPassStrength = calculatePassphraseStrength(newPass);

  const fetchStatus = async () => {
    try {
      setIsLoading(true);
      const res = await lockedApi.getStatus();
      setStatus(res);
      setAutoLockMinutes(res.auto_lock_minutes || 5);
      setLockOnTabHidden(!!res.lock_on_tab_hidden);
    } catch (err) {
      console.error("Failed to fetch locked vault status:", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  const handleUpdateSettings = async (newAutoLock, newTabHidden) => {
    try {
      await lockedApi.updateSettings({
        auto_lock_minutes: newAutoLock,
        lock_on_tab_hidden: newTabHidden,
      });
      setAutoLockMinutes(newAutoLock);
      setLockOnTabHidden(newTabHidden);
      lockedStore.autoLockMinutes = newAutoLock;
      lockedStore.lockOnTabHidden = newTabHidden;
      if (showNotice) showNotice("Locked folder preferences updated.");
    } catch (err) {
      if (showNotice) showNotice("Failed to update settings.");
    }
  };

  // Change Passphrase submit
  const handleChangePassphrase = async () => {
    if (!newPassStrength.isStrong) {
      setChangePassError("New passphrase must be at least 10 chars with score 3+.");
      return;
    }
    if (newPass !== confirmNewPass) {
      setChangePassError("New passphrases do not match.");
      return;
    }

    setIsChangingPass(true);
    setChangePassError("");

    try {
      // 1. Fetch current wrapped params
      const params = await lockedApi.getParams();
      const oldSalt = hexToBytes(params.salt);
      const oldKek = await deriveKEK(currentPass, oldSalt, params.kdf_params);

      // 2. Unwrap VMK with old KEK
      const vmk = await unwrapKey(params.wrapped_vmk, oldKek);

      // 3. Derive new KEK with fresh salt
      const newSalt = new Uint8Array(16);
      crypto.getRandomValues(newSalt);
      const newKdfParams = {
        algorithm: "Argon2id",
        m: 65536,
        t: 3,
        p: 1,
      };
      const newKek = await deriveKEK(newPass, newSalt, newKdfParams);

      // 4. Wrap VMK with new KEK
      const newWrappedVmk = await wrapKey(vmk, newKek);

      // 5. Handle step-up token if TOTP code provided
      let stepUpToken = null;
      if (passTotpCode.length === 6) {
        const stepUpRes = await totpApi.requestStepUp(passTotpCode, "change_locked_passphrase");
        stepUpToken = stepUpRes.step_up_token;
      }

      await lockedApi.rewrap(
        {
          new_salt: bytesToHex(newSalt),
          new_kdf_params: newKdfParams,
          new_wrapped_vmk: newWrappedVmk,
        },
        stepUpToken
      );

      setShowChangePassModal(false);
      setCurrentPass("");
      setNewPass("");
      setConfirmNewPass("");
      setPassTotpCode("");
      if (showNotice) showNotice("Locked folder passphrase changed successfully.");
      fetchStatus();
    } catch (err) {
      setChangePassError(err.message || "Failed to change passphrase.");
    } finally {
      setIsChangingPass(false);
    }
  };

  // Rotate Recovery Key init
  const handleOpenRotateRecovery = () => {
    const raw = generateRecoveryKey();
    const formatted = encodeRecoveryKey(raw);
    setNewRecKeyBytes(raw);
    setNewRecKeyStr(formatted);
    setRecSavedConfirm(false);
    setRotateRecError("");
    setRecCurrentPass("");
    setRecTotpCode("");
    setShowRotateRecModal(true);
  };

  // Rotate Recovery Key submit
  const handleRotateRecoverySubmit = async () => {
    if (!recSavedConfirm) {
      setRotateRecError("Please confirm that you have saved the new recovery key.");
      return;
    }

    setIsRotatingRec(true);
    setRotateRecError("");

    try {
      // 1. Fetch current wrapped params
      const params = await lockedApi.getParams();
      const salt = hexToBytes(params.salt);
      const kek = await deriveKEK(recCurrentPass, salt, params.kdf_params);

      // 2. Unwrap VMK
      const vmk = await unwrapKey(params.wrapped_vmk, kek);

      // 3. Wrap VMK with new recovery key
      const newWrappedVmkRecovery = await wrapKey(vmk, newRecKeyBytes);

      // 4. Handle step-up token if TOTP code provided
      let stepUpToken = null;
      if (recTotpCode.length === 6) {
        const stepUpRes = await totpApi.requestStepUp(recTotpCode, "rotate_recovery_key");
        stepUpToken = stepUpRes.step_up_token;
      }

      await lockedApi.rotateRecovery(
        { new_wrapped_vmk_recovery: newWrappedVmkRecovery },
        stepUpToken
      );

      setShowRotateRecModal(false);
      if (showNotice) showNotice("Recovery key rotated successfully.");
      fetchStatus();
    } catch (err) {
      setRotateRecError(err.message || "Failed to rotate recovery key.");
    } finally {
      setIsRotatingRec(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-6 bg-tv-sheet border border-tv-rule rounded-xl space-y-3">
        <div className="h-5 w-48 bg-tv-fog animate-pulse rounded" />
        <div className="h-4 w-72 bg-tv-fog animate-pulse rounded" />
      </div>
    );
  }

  return (
    <div className="bg-tv-sheet border border-tv-rule rounded-xl overflow-hidden shadow-sm space-y-0">
      {/* Header */}
      <div className="p-5 border-b border-tv-rule flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-tv-marigold/10 border border-tv-marigold/20 text-tv-marigold">
            <Lock className="w-5 h-5 text-tv-ink" />
          </div>
          <div>
            <h3 className="text-xs font-semibold text-tv-ink">
              Locked Folder (Client-Side Encryption)
            </h3>
            <p className="text-[11px] text-tv-slate mt-0.5">
              Zero-knowledge private vault where file contents and names are encrypted in your browser before upload.
            </p>
          </div>
        </div>

        <div>
          {status?.is_configured ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>Configured & Active</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setShowSetupModal(true)}
              className="px-3.5 py-1.5 bg-tv-ink text-tv-sheet rounded-lg text-xs font-medium hover:opacity-90 flex items-center gap-1.5 transition-opacity"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Set Up Locked Folder</span>
            </button>
          )}
        </div>
      </div>

      {status?.is_configured && (
        <div className="p-5 space-y-6">
          {/* Key Management Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-4 bg-tv-fog/40 border border-tv-rule rounded-lg space-y-2 flex flex-col justify-between">
              <div>
                <h4 className="text-xs font-medium text-tv-ink">Change Passphrase</h4>
                <p className="text-[11px] text-tv-slate mt-0.5 leading-relaxed">
                  Re-wraps your Vault Master Key with a new Argon2id passphrase key without having to re-encrypt any files.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setChangePassError("");
                  setShowChangePassModal(true);
                }}
                className="mt-2 self-start px-3 py-1.5 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-sheet text-tv-ink text-xs font-medium transition-colors"
              >
                Change Passphrase
              </button>
            </div>

            <div className="p-4 bg-tv-fog/40 border border-tv-rule rounded-lg space-y-2 flex flex-col justify-between">
              <div>
                <h4 className="text-xs font-medium text-tv-ink">Rotate Recovery Key</h4>
                <p className="text-[11px] text-tv-slate mt-0.5 leading-relaxed">
                  Generates a new 256-bit emergency recovery key and invalidates any previously issued recovery codes.
                </p>
              </div>
              <button
                type="button"
                onClick={handleOpenRotateRecovery}
                className="mt-2 self-start px-3 py-1.5 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-sheet text-tv-ink text-xs font-medium transition-colors"
              >
                Rotate Recovery Key
              </button>
            </div>
          </div>

          {/* Auto-Lock & Tab Hidden Options */}
          <div className="p-4 bg-tv-fog/30 border border-tv-rule rounded-lg space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-xs font-medium text-tv-ink flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-tv-slate" />
                  <span>Inactivity Auto-Lock</span>
                </span>
                <p className="text-[11px] text-tv-slate mt-0.5">
                  Wipes the master key from browser memory after idle time.
                </p>
              </div>
              <select
                value={autoLockMinutes}
                onChange={(e) => handleUpdateSettings(parseInt(e.target.value, 10), lockOnTabHidden)}
                className="h-8 px-2.5 text-xs bg-tv-sheet border border-tv-rule rounded-lg text-tv-ink focus:outline-none"
              >
                <option value={1}>1 minute</option>
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={30}>30 minutes</option>
                <option value={60}>60 minutes</option>
                <option value={0}>Never (Until tab closed)</option>
              </select>
            </div>

            <div className="pt-3 border-t border-tv-rule/60 flex items-center justify-between">
              <div>
                <span className="text-xs font-medium text-tv-ink flex items-center gap-1.5">
                  <Laptop className="w-3.5 h-3.5 text-tv-slate" />
                  <span>Lock immediately when tab is hidden</span>
                </span>
                <p className="text-[11px] text-tv-slate mt-0.5">
                  Wipes memory keys whenever you switch tabs or minimize the browser window.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={lockOnTabHidden}
                  onChange={(e) => handleUpdateSettings(autoLockMinutes, e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-tv-rule peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-tv-ink" />
              </label>
            </div>
          </div>

          {/* Zero-Knowledge Transparency Breakdown Card */}
          <div className="p-4 bg-tv-fog/20 border border-tv-rule rounded-lg space-y-3">
            <h4 className="text-xs font-semibold text-tv-ink flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-tv-ink" />
              <span>Zero-Knowledge Security Architecture</span>
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
              <div className="p-3 bg-tv-sheet border border-tv-rule rounded-lg space-y-1.5">
                <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                  What the server & Telegram see:
                </div>
                <ul className="list-disc list-inside space-y-1 text-tv-slate">
                  <li>Opaque random UUID file identifiers</li>
                  <li>Generic filenames: <code className="text-tv-ink">locked-&lt;uuid&gt;.bin</code></li>
                  <li>Ciphertext sizes & ciphertext SHA-256 hashes</li>
                  <li>Wrapped VMK with Argon2id salt and parameters</li>
                </ul>
              </div>

              <div className="p-3 bg-tv-sheet border border-tv-rule rounded-lg space-y-1.5">
                <div className="font-semibold text-tv-ink">
                  What the server & Telegram NEVER see:
                </div>
                <ul className="list-disc list-inside space-y-1 text-tv-slate">
                  <li>Plaintext file contents or binary data</li>
                  <li>Original filenames, extensions, or folder paths</li>
                  <li>Thumbnails, image previews, or video frames</li>
                  <li>Passphrase, Recovery Key, VMK, or KEK</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Setup Modal */}
      <LockedFolderSetupModal
        isOpen={showSetupModal}
        onClose={() => setShowSetupModal(false)}
        onComplete={() => {
          fetchStatus();
          if (showNotice) showNotice("Locked folder setup complete and unlocked!");
        }}
      />

      {/* Change Passphrase Modal */}
      {showChangePassModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-tv-sheet border border-tv-rule rounded-xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-xs font-semibold text-tv-ink">Change Locked Folder Passphrase</h3>

            {changePassError && (
              <div className="p-2.5 bg-tv-fault/10 border border-tv-fault/30 rounded text-tv-fault text-[11px]">
                {changePassError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  Current Passphrase
                </label>
                <input
                  type="password"
                  value={currentPass}
                  onChange={(e) => setCurrentPass(e.target.value)}
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  New Passphrase (min 10 chars, score 3+)
                </label>
                <input
                  type="password"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs focus:outline-none"
                />
                <div className="mt-1 text-[10px] text-tv-slate">
                  Strength: {newPassStrength.score}/4 ({newPassStrength.isStrong ? "Acceptable" : "Too weak"})
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  Confirm New Passphrase
                </label>
                <input
                  type="password"
                  value={confirmNewPass}
                  onChange={(e) => setConfirmNewPass(e.target.value)}
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  TOTP 6-Digit Code (if Two-Factor Authentication is active)
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={passTotpCode}
                  onChange={(e) => setPassTotpCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="Optional if 2FA disabled"
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs font-mono focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-tv-rule">
              <button
                type="button"
                onClick={() => setShowChangePassModal(false)}
                className="px-3 py-1.5 text-xs text-tv-slate hover:text-tv-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isChangingPass || !currentPass || !newPassStrength.isStrong}
                onClick={handleChangePassphrase}
                className="px-4 py-1.5 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40"
              >
                {isChangingPass ? "Re-wrapping VMK..." : "Save Passphrase"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rotate Recovery Key Modal */}
      {showRotateRecModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-tv-sheet border border-tv-rule rounded-xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-xs font-semibold text-tv-ink">Rotate Emergency Recovery Key</h3>

            {rotateRecError && (
              <div className="p-2.5 bg-tv-fault/10 border border-tv-fault/30 rounded text-tv-fault text-[11px]">
                {rotateRecError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="p-3 bg-tv-fog border border-tv-rule rounded-lg space-y-2">
                <span className="text-[11px] text-tv-slate">New Recovery Key:</span>
                <div className="font-mono text-xs font-semibold text-tv-ink break-all select-all">
                  {newRecKeyStr}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  Current Passphrase (to authorize re-wrapping)
                </label>
                <input
                  type="password"
                  value={recCurrentPass}
                  onChange={(e) => setRecCurrentPass(e.target.value)}
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-tv-slate mb-1">
                  TOTP 6-Digit Code (if Two-Factor Authentication is active)
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={recTotpCode}
                  onChange={(e) => setRecTotpCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="Optional if 2FA disabled"
                  className="w-full h-8 px-2.5 bg-tv-fog border border-tv-rule rounded-lg text-tv-ink text-xs font-mono focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={recSavedConfirm}
                  onChange={(e) => setRecSavedConfirm(e.target.checked)}
                  className="mt-0.5 rounded border-tv-rule text-tv-ink focus:ring-0"
                />
                <span className="text-[11px] text-tv-slate leading-tight">
                  I have saved this new recovery key in a safe offline location.
                </span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-tv-rule">
              <button
                type="button"
                onClick={() => setShowRotateRecModal(false)}
                className="px-3 py-1.5 text-xs text-tv-slate hover:text-tv-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRotatingRec || !recCurrentPass || !recSavedConfirm}
                onClick={handleRotateRecoverySubmit}
                className="px-4 py-1.5 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40"
              >
                {isRotatingRec ? "Re-wrapping..." : "Rotate Key"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

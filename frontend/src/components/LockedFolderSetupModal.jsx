import React, { useState } from "react";
import {
  Lock,
  Shield,
  Key,
  Copy,
  Download,
  CheckCircle,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  X,
  Eye,
  EyeOff,
  Sparkles,
} from "lucide-react";
import {
  generateVMK,
  generateRecoveryKey,
  encodeRecoveryKey,
  deriveKEK,
  wrapKey,
  bytesToHex,
} from "../lib/lockedCrypto";
import { calculatePassphraseStrength } from "../lib/passphraseStrength";
import { lockedStore } from "../lib/lockedStore";
import { lockedApi } from "../lib/api";

export function LockedFolderSetupModal({ isOpen, onClose, onComplete }) {
  const [step, setStep] = useState(1);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [recoveryKeyBytes, setRecoveryKeyBytes] = useState(null);
  const [recoveryKeyStr, setRecoveryKeyStr] = useState("");
  const [hasCopiedRecovery, setHasCopiedRecovery] = useState(false);
  const [hasConfirmedSaved, setHasConfirmedSaved] = useState(false);
  const [testPassphrase, setTestPassphrase] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const strength = calculatePassphraseStrength(passphrase);

  // Advance to Step 3: Generate Recovery Key
  const handleProceedToRecovery = () => {
    if (!strength.isStrong) {
      setErrorMsg("Please choose a stronger passphrase (min 10 chars, score 3+).");
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setErrorMsg("Passphrases do not match.");
      return;
    }
    setErrorMsg("");

    // Generate 256-bit recovery key
    const rawRec = generateRecoveryKey();
    const formatted = encodeRecoveryKey(rawRec);
    setRecoveryKeyBytes(rawRec);
    setRecoveryKeyStr(formatted);
    setStep(3);
  };

  const handleCopyRecovery = () => {
    navigator.clipboard.writeText(recoveryKeyStr);
    setHasCopiedRecovery(true);
    setTimeout(() => setHasCopiedRecovery(false), 3000);
  };

  const handleDownloadRecovery = () => {
    const content =
      `TELEVAULT LOCKED FOLDER - EMERGENCY RECOVERY KEY\n` +
      `====================================================\n\n` +
      `Date Generated: ${new Date().toISOString()}\n\n` +
      `Recovery Key:\n${recoveryKeyStr}\n\n` +
      `IMPORTANT:\n` +
      `- Keep this file in a safe, offline location (e.g. encrypted flash drive or printed paper).\n` +
      `- If you ever forget your passphrase, this recovery key is the ONLY way to regain access.\n` +
      `- The TeleVault server and staff CANNOT recover your files if both keys are lost.\n`;

    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `televault-recovery-key-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Finalize setup
  const handleFinalizeSetup = async () => {
    if (testPassphrase !== passphrase) {
      setErrorMsg("Passphrase does not match. Please verify your passphrase.");
      return;
    }

    setIsSubmitting(true);
    setErrorMsg("");

    try {
      // 1. Generate 256-bit VMK
      const vmk = generateVMK();

      // 2. Derive KEK from passphrase
      const salt = new Uint8Array(16);
      crypto.getRandomValues(salt);
      const kdfParams = {
        algorithm: "Argon2id",
        m: 65536, // 64 MiB
        t: 3,     // 3 iterations
        p: 1,     // 1 parallelism
      };

      const kek = await deriveKEK(passphrase, salt, kdfParams);

      // 3. Wrap VMK with KEK (AES-256-GCM)
      const wrappedVmk = await wrapKey(vmk, kek);

      // 4. Wrap VMK with Recovery Key (AES-256-GCM)
      const wrappedVmkRecovery = await wrapKey(vmk, recoveryKeyBytes);

      // 5. Submit to backend
      const payload = {
        kdf_params: kdfParams,
        salt: bytesToHex(salt),
        wrapped_vmk: wrappedVmk,
        wrapped_vmk_recovery: wrappedVmkRecovery,
        key_version: 1,
        auto_lock_minutes: 5,
        lock_on_tab_hidden: false,
      };

      const res = await lockedApi.setup(payload);

      // 6. Set store state and unlock
      lockedStore.setVaultParams({
        ...payload,
        vault_id: res.vault_id,
      });
      await lockedStore.unlockWithPassphrase(passphrase);

      if (onComplete) onComplete();
      onClose();
    } catch (err) {
      setErrorMsg(err.message || "Failed to initialize locked vault.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
      <div className="bg-tv-sheet border border-tv-rule rounded-xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-tv-rule flex items-center justify-between bg-tv-fog/40">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-tv-marigold/10 text-tv-marigold border border-tv-marigold/20">
              <Lock className="w-5 h-5 text-tv-ink" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-tv-ink">Set Up Locked Folder</h2>
              <p className="text-[11px] text-tv-slate">Step {step} of 4</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-tv-slate hover:text-tv-ink hover:bg-tv-fog transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {errorMsg && (
            <div className="p-3 bg-tv-fault/10 border border-tv-fault/30 rounded-lg text-tv-fault flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* STEP 1: Zero-Knowledge Explanation */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="p-4 bg-tv-fog/50 border border-tv-rule rounded-lg space-y-3">
                <div className="flex items-start gap-2.5">
                  <Shield className="w-5 h-5 text-tv-ink shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-semibold text-tv-ink text-xs">Client-Side Zero-Knowledge Privacy</h3>
                    <p className="text-tv-slate text-[11px] mt-1 leading-relaxed">
                      Your locked folder is completely isolated from normal cloud storage using high-grade browser cryptography:
                    </p>
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-tv-rule/60 text-[11px] text-tv-slate">
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-tv-ink">1.</span>
                    <span>Files are encrypted <strong>in your browser</strong> before being sent to Telegram.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-tv-ink">2.</span>
                    <span>The server and Telegram <strong>never see</strong> your passphrase, keys, or filenames.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-tv-ink">3.</span>
                    <span>If you lose both your passphrase and recovery key, <strong>nobody can recover your data</strong>.</span>
                  </div>
                </div>
              </div>

              <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-700 dark:text-amber-300 text-[11px] leading-relaxed">
                <strong>Why no short PIN?</strong> A 4 to 6 digit PIN can be brute-forced in seconds if a database is ever stolen. A strong passphrase with memory-hardened Argon2id derivation ensures your files remain mathematically secure.
              </div>
            </div>
          )}

          {/* STEP 2: Create Passphrase */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-tv-ink mb-1">
                  Create Master Passphrase
                </label>
                <div className="relative">
                  <input
                    type={showPassphrase ? "text" : "password"}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Enter at least 10 characters..."
                    className="w-full h-9 px-3 pr-10 text-xs bg-tv-fog border border-tv-rule rounded-lg focus:outline-none focus:border-tv-ink text-tv-ink"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassphrase(!showPassphrase)}
                    className="absolute right-2.5 top-2.5 text-tv-slate hover:text-tv-ink"
                  >
                    {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Strength Meter */}
              <div className="space-y-1.5 p-3 bg-tv-fog/40 border border-tv-rule rounded-lg">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-tv-slate">Strength:</span>
                  <span className="font-medium text-tv-ink">
                    {strength.score === 4
                      ? "Very Strong"
                      : strength.score === 3
                      ? "Strong"
                      : strength.score === 2
                      ? "Fair"
                      : "Weak (Unsafe)"}
                    {" "}(~{strength.entropy} bits)
                  </span>
                </div>
                <div className="h-1.5 w-full bg-tv-rule rounded-full overflow-hidden flex gap-1">
                  {[1, 2, 3, 4].map((lvl) => (
                    <div
                      key={lvl}
                      className={`h-full flex-1 transition-all ${
                        strength.score >= lvl
                          ? strength.score >= 3
                            ? "bg-emerald-500"
                            : "bg-amber-500"
                          : "bg-transparent"
                      }`}
                    />
                  ))}
                </div>
                {strength.warning && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">
                    {strength.warning}
                  </p>
                )}
                {strength.suggestions?.[0] && (
                  <p className="text-[10px] text-tv-slate">
                    Tip: {strength.suggestions[0]}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-tv-ink mb-1">
                  Confirm Passphrase
                </label>
                <input
                  type={showPassphrase ? "text" : "password"}
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Re-enter your passphrase..."
                  className="w-full h-9 px-3 text-xs bg-tv-fog border border-tv-rule rounded-lg focus:outline-none focus:border-tv-ink text-tv-ink"
                />
              </div>
            </div>
          )}

          {/* STEP 3: Emergency Recovery Key */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-800 dark:text-amber-200 text-[11px] leading-relaxed">
                <strong>Important:</strong> This 256-bit recovery key will only be shown <strong>ONCE</strong>. If you lose your passphrase, this is your only way to regain access to your locked files.
              </div>

              <div className="p-3.5 bg-tv-fog border border-tv-rule rounded-lg space-y-2">
                <div className="flex items-center justify-between text-[11px] text-tv-slate">
                  <span>Emergency Recovery Key (Grouped Base32):</span>
                  <Key className="w-3.5 h-3.5" />
                </div>
                <div className="font-mono text-xs font-semibold text-tv-ink break-all select-all tracking-wider py-1">
                  {recoveryKeyStr}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyRecovery}
                  className="flex-1 h-8 px-3 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-sheet text-tv-ink text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{hasCopiedRecovery ? "Copied!" : "Copy Key"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadRecovery}
                  className="flex-1 h-8 px-3 bg-tv-fog border border-tv-rule rounded-lg hover:bg-tv-sheet text-tv-ink text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download .txt</span>
                </button>
              </div>

              <label className="flex items-start gap-2 pt-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hasConfirmedSaved}
                  onChange={(e) => setHasConfirmedSaved(e.target.checked)}
                  className="mt-0.5 rounded border-tv-rule text-tv-ink focus:ring-0"
                />
                <span className="text-[11px] text-tv-slate leading-tight">
                  I have saved this recovery key in a safe, offline location. I understand TeleVault cannot restore my data if I lose it.
                </span>
              </label>
            </div>
          )}

          {/* STEP 4: Immediate Test Unlock Verification */}
          {step === 4 && (
            <div className="space-y-4">
              <div className="p-3 bg-tv-fog/50 border border-tv-rule rounded-lg text-[11px] text-tv-slate">
                Please enter your passphrase one final time to verify you remember it before we encrypt and initialize your vault.
              </div>

              <div>
                <label className="block text-xs font-medium text-tv-ink mb-1">
                  Verify Passphrase
                </label>
                <input
                  type="password"
                  value={testPassphrase}
                  onChange={(e) => setTestPassphrase(e.target.value)}
                  placeholder="Enter passphrase to test unlock..."
                  className="w-full h-9 px-3 text-xs bg-tv-fog border border-tv-rule rounded-lg focus:outline-none focus:border-tv-ink text-tv-ink"
                />
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-tv-rule flex items-center justify-between bg-tv-fog/30">
          {step > 1 ? (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setErrorMsg("");
                setStep(step - 1);
              }}
              className="px-3.5 py-1.5 text-xs text-tv-slate hover:text-tv-ink rounded-lg flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
          ) : (
            <div />
          )}

          {step === 1 && (
            <button
              type="button"
              onClick={() => setStep(2)}
              className="px-4 py-2 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 flex items-center gap-1.5 transition-opacity"
            >
              <span>Get Started</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {step === 2 && (
            <button
              type="button"
              disabled={!strength.isStrong || passphrase !== confirmPassphrase}
              onClick={handleProceedToRecovery}
              className="px-4 py-2 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40 flex items-center gap-1.5 transition-opacity"
            >
              <span>Continue to Recovery Key</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {step === 3 && (
            <button
              type="button"
              disabled={!hasConfirmedSaved}
              onClick={() => {
                setErrorMsg("");
                setStep(4);
              }}
              className="px-4 py-2 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40 flex items-center gap-1.5 transition-opacity"
            >
              <span>Continue to Test Unlock</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {step === 4 && (
            <button
              type="button"
              disabled={!testPassphrase || isSubmitting}
              onClick={handleFinalizeSetup}
              className="px-4 py-2 bg-tv-ink text-tv-sheet text-xs font-medium rounded-lg hover:opacity-90 disabled:opacity-40 flex items-center gap-1.5 transition-opacity"
            >
              {isSubmitting ? (
                <>
                  <Sparkles className="w-3.5 h-3.5 animate-spin" />
                  <span>Deriving KEK & Initializing...</span>
                </>
              ) : (
                <>
                  <CheckCircle className="w-3.5 h-3.5" />
                  <span>Complete Setup & Unlock</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

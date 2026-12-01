import React, { useState, useEffect } from "react";
import { totpApi } from "../lib/api";
import { formatDateWithPref } from "../lib/formatters";
import { preferencesStore } from "../lib/preferences";
import { StepUpModal } from "./StepUpModal";
import {
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  QrCode,
  Copy,
  Check,
  Download,
  AlertTriangle,
  RefreshCw,
  Trash2,
  Laptop,
  CheckCircle2,
  X,
} from "lucide-react";

export function TwoFactorAuthCard({ showNotice }) {
  const [status, setStatus] = useState(null);
  const [trustedDevices, setTrustedDevices] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isActionPending, setIsActionPending] = useState(false);
  const [preferences, setPreferences] = useState(preferencesStore.get());

  // Setup Wizard State
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [setupStep, setSetupStep] = useState(1); // 1: QR & Secret, 2: Verify Code, 3: Show Recovery Codes
  const [setupData, setSetupData] = useState(null); // { secret, manual_key, provisioning_uri, qr_data_uri }
  const [verifyCode, setVerifyCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [savedCodesConfirmed, setSavedCodesConfirmed] = useState(false);
  const [setupError, setSetupError] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Disable 2FA Modal
  const [showDisableModal, setShowDisableModal] = useState(false);

  // Regenerate Recovery Codes Modal
  const [showRegenModal, setShowRegenModal] = useState(false);
  const [newRegenCodes, setNewRegenCodes] = useState(null);
  const [regenConfirmed, setRegenConfirmed] = useState(false);

  useEffect(() => {
    return preferencesStore.subscribe((next) => setPreferences(next));
  }, []);

  const loadData = async () => {
    try {
      const [statusRes, devicesRes] = await Promise.all([
        totpApi.getStatus().catch(() => null),
        totpApi.getTrustedDevices().catch(() => []),
      ]);
      if (statusRes) setStatus(statusRes);
      if (devicesRes) setTrustedDevices(devicesRes);
    } catch {
      // ignore
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Setup Flow
  const handleStartSetup = async () => {
    setIsActionPending(true);
    setSetupError(null);
    try {
      const data = await totpApi.setup();
      setSetupData(data);
      setSetupStep(1);
      setVerifyCode("");
      setRecoveryCodes([]);
      setSavedCodesConfirmed(false);
      setShowSetupModal(true);
    } catch (err) {
      showNotice(err.message || "Failed to initiate 2FA setup.");
    } finally {
      setIsActionPending(false);
    }
  };

  const handleVerifySetup = async (e) => {
    if (e) e.preventDefault();
    if (!verifyCode || verifyCode.length !== 6) {
      setSetupError("Please enter a valid 6-digit verification code.");
      return;
    }

    setIsActionPending(true);
    setSetupError(null);

    try {
      const res = await totpApi.enable(setupData.secret, verifyCode.trim());
      setRecoveryCodes(res.recovery_codes || []);
      setSetupStep(3);
      loadData();
    } catch (err) {
      setSetupError(err.message || "Verification failed. Please check the code and try again.");
    } finally {
      setIsActionPending(false);
    }
  };

  const handleCopyKey = () => {
    if (setupData?.secret) {
      navigator.clipboard.writeText(setupData.secret);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    }
  };

  const handleCopyCodes = (codesList) => {
    const text = codesList.join("\n");
    navigator.clipboard.writeText(text);
    setCopiedCodes(true);
    setTimeout(() => setCopiedCodes(false), 2000);
  };

  const handleDownloadCodes = (codesList) => {
    const text = `TeleVault Emergency Recovery Codes\nGenerated: ${new Date().toISOString()}\n\n` +
      codesList.map((c, i) => `${i + 1}. ${c}`).join("\n") +
      `\n\nEach code can only be used once. Keep these codes in a secure, offline location.`;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `televault-recovery-codes-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Disable 2FA
  const handleDisable2FA = async (stepUpToken) => {
    setIsActionPending(true);
    try {
      await totpApi.disable(stepUpToken);
      setShowDisableModal(false);
      showNotice("Two-factor authentication has been disabled.");
      loadData();
    } catch (err) {
      showNotice(err.message || "Failed to disable 2FA.");
    } finally {
      setIsActionPending(false);
    }
  };

  // Regenerate Recovery Codes
  const handleRegenerateCodes = async (stepUpToken) => {
    setIsActionPending(true);
    try {
      const res = await totpApi.regenerateRecovery(stepUpToken);
      setShowRegenModal(false);
      setNewRegenCodes(res.recovery_codes || []);
      setRegenConfirmed(false);
      showNotice("New emergency recovery codes generated.");
      loadData();
    } catch (err) {
      showNotice(err.message || "Failed to regenerate recovery codes.");
    } finally {
      setIsActionPending(false);
    }
  };

  // Revoke Trusted Device
  const handleRevokeDevice = async (deviceId, deviceName) => {
    try {
      await totpApi.revokeTrustedDevice(deviceId);
      showNotice(`Revoked trusted device "${deviceName}".`);
      loadData();
    } catch (err) {
      showNotice(err.message || "Failed to revoke trusted device.");
    }
  };

  const isEnabled = status?.totp_enabled;

  return (
    <div className="bg-tv-sheet border border-tv-rule rounded p-5 space-y-6">
      {/* Header & Status */}
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-tv-ink">
              Two-Factor Authentication (TOTP)
            </h3>
            {isEnabled ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-tv-fog text-tv-ink border border-tv-rule rounded">
                <CheckCircle2 className="w-3 h-3 text-tv-ink" />
                Enabled
              </span>
            ) : (
              <span className="px-2 py-0.5 text-[11px] font-medium text-tv-slate bg-tv-fog border border-tv-rule rounded">
                Disabled
              </span>
            )}
          </div>
          <p className="text-xs text-tv-slate leading-relaxed max-w-xl">
            Protect your archive with an additional verification code from an authenticator app (Google Authenticator, Aegis, 1Password) every time you sign in.
          </p>
        </div>

        {/* Action Button */}
        <div>
          {isEnabled ? (
            <button
              type="button"
              onClick={() => setShowDisableModal(true)}
              className="px-3 py-1.5 border border-tv-rule text-xs font-medium text-tv-slate hover:text-tv-fault hover:border-tv-fault rounded transition-colors"
            >
              Disable 2FA
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartSetup}
              disabled={isActionPending}
              className="px-3 py-1.5 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 disabled:opacity-40 transition-opacity flex items-center gap-1.5 shadow-xs"
            >
              {isActionPending ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeyRound className="w-3.5 h-3.5" />
              )}
              Set Up 2FA
            </button>
          )}
        </div>
      </div>

      {/* When Enabled: Status metrics & recovery codes card */}
      {isEnabled && (
        <div className="space-y-4 pt-2 border-t border-tv-rule">
          <div className="p-3 bg-tv-fog/40 border border-tv-rule rounded flex items-center justify-between text-xs">
            <div className="flex items-center gap-3">
              <KeyRound className="w-4 h-4 text-tv-ink" />
              <div>
                <span className="font-medium text-tv-ink">Single-Use Recovery Codes: </span>
                <span className="text-tv-slate">
                  {status.recovery_codes_remaining} remaining of 10
                </span>
                {status.recovery_codes_remaining <= 2 && (
                  <span className="ml-2 px-1.5 py-0.5 text-[10px] bg-tv-fault/10 text-tv-fault border border-tv-fault/20 rounded font-semibold">
                    Running Low
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowRegenModal(true)}
              className="text-xs text-tv-ink hover:underline font-medium"
            >
              Regenerate codes
            </button>
          </div>

          {/* Trusted Devices Section */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-tv-ink">Trusted Devices (30 Days)</h4>
              <span className="text-[11px] text-tv-slate">
                {trustedDevices.length} active device{trustedDevices.length === 1 ? "" : "s"}
              </span>
            </div>

            {trustedDevices.length === 0 ? (
              <p className="text-xs text-tv-slate p-3 bg-tv-fog/30 border border-tv-rule rounded italic">
                No trusted devices. You will be prompted for your authenticator code on every sign in.
              </p>
            ) : (
              <div className="space-y-1.5">
                {trustedDevices.map((dev) => (
                  <div
                    key={dev.id}
                    className="p-3 bg-tv-fog/30 border border-tv-rule rounded flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-3">
                      <Laptop className="w-4 h-4 text-tv-slate" />
                      <div>
                        <div className="font-medium text-tv-ink flex items-center gap-2">
                          <span>{dev.device_name || "Web Browser"}</span>
                          {dev.ip_address && (
                            <span className="text-[11px] font-mono text-tv-slate">
                              ({dev.ip_address})
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-tv-slate mt-0.5">
                          Trusted on {formatDateWithPref(dev.created_at, preferences.dateFormat)} • Expires{" "}
                          {formatDateWithPref(dev.expires_at, preferences.dateFormat)}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRevokeDevice(dev.id, dev.device_name)}
                      className="px-2 py-1 text-xs text-tv-slate hover:text-tv-fault border border-tv-rule hover:border-tv-fault rounded transition-colors"
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SETUP WIZARD MODAL */}
      {showSetupModal && setupData && (
        <div className="fixed inset-0 z-50 bg-tv-ink/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-tv-sheet border border-tv-rule rounded-panel max-w-lg w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] overflow-y-auto">
            <button
              type="button"
              onClick={() => setShowSetupModal(false)}
              className="absolute right-4 top-4 text-tv-slate hover:text-tv-ink"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="mb-4">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-tv-slate">
                Step {setupStep} of 3
              </span>
              <h3 className="text-base font-semibold text-tv-ink mt-0.5">
                {setupStep === 1 && "Scan QR Code"}
                {setupStep === 2 && "Enter Verification Code"}
                {setupStep === 3 && "Save Emergency Recovery Codes"}
              </h3>
            </div>

            {setupError && (
              <div className="mb-4 p-2.5 rounded bg-tv-fault/10 border border-tv-fault/20 text-tv-fault text-xs">
                {setupError}
              </div>
            )}

            {/* STEP 1: SCAN QR */}
            {setupStep === 1 && (
              <div className="space-y-4">
                <p className="text-xs text-tv-slate">
                  Scan this QR code with your authenticator app (Google Authenticator, Aegis, 1Password, Ente):
                </p>

                <div className="flex justify-center p-4 bg-white border border-tv-rule rounded max-w-xs mx-auto">
                  <img
                    src={setupData.qr_data_uri}
                    alt="2FA QR Code"
                    className="w-48 h-48 block"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-tv-slate">
                    Or enter this secret key manually:
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={setupData.secret}
                      className="flex-1 h-9 px-3 font-mono text-xs bg-tv-fog border border-tv-rule rounded text-tv-ink select-all"
                    />
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      className="h-9 px-3 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog flex items-center gap-1.5 shrink-0"
                    >
                      {copiedKey ? <Check className="w-3.5 h-3.5 text-tv-ink" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedKey ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                <div className="pt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSetupModal(false)}
                    className="h-9 px-4 border border-tv-rule rounded text-xs font-medium text-tv-slate hover:text-tv-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSetupError(null);
                      setSetupStep(2);
                    }}
                    className="h-9 px-4 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90"
                  >
                    Continue to verification
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: VERIFY CODE */}
            {setupStep === 2 && (
              <form onSubmit={handleVerifySetup} className="space-y-4">
                <p className="text-xs text-tv-slate">
                  Enter the 6-digit code currently shown in your authenticator app to confirm setup:
                </p>

                <div>
                  <input
                    type="text"
                    autoFocus
                    maxLength={6}
                    placeholder="123456"
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                    className="w-full h-12 text-center font-mono text-xl tracking-widest bg-tv-sheet border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink tabular-nums"
                  />
                </div>

                <div className="pt-3 flex justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSetupError(null);
                      setSetupStep(1);
                    }}
                    className="h-9 px-4 border border-tv-rule rounded text-xs font-medium text-tv-slate hover:text-tv-ink"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={isActionPending || verifyCode.length !== 6}
                    className="h-9 px-4 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 disabled:opacity-40 flex items-center gap-1.5"
                  >
                    {isActionPending ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      "Verify & Enable"
                    )}
                  </button>
                </div>
              </form>
            )}

            {/* STEP 3: RECOVERY CODES */}
            {setupStep === 3 && (
              <div className="space-y-4">
                <div className="p-3 bg-tv-marigold/10 border border-tv-marigold/30 text-tv-ink rounded text-xs leading-relaxed">
                  <strong>Important:</strong> These recovery codes are the ONLY way to access your account if you lose your phone or authenticator app. They will <strong>never be shown again</strong>.
                </div>

                <div className="grid grid-cols-2 gap-2 p-3 bg-tv-fog border border-tv-rule rounded font-mono text-xs">
                  {recoveryCodes.map((c, i) => (
                    <div key={i} className="py-1 px-2 bg-tv-sheet rounded border border-tv-rule text-center">
                      {c}
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyCodes(recoveryCodes)}
                    className="flex-1 h-8 px-3 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog flex items-center justify-center gap-1.5"
                  >
                    {copiedCodes ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCodes ? "Copied" : "Copy All Codes"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadCodes(recoveryCodes)}
                    className="flex-1 h-8 px-3 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download as .txt
                  </button>
                </div>

                <label className="flex items-start gap-2.5 pt-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={savedCodesConfirmed}
                    onChange={(e) => setSavedCodesConfirmed(e.target.checked)}
                    className="w-4 h-4 mt-0.5 rounded border-tv-rule text-tv-ink focus:ring-0 cursor-pointer accent-tv-ink"
                  />
                  <span className="text-xs text-tv-slate select-none">
                    I have saved these 10 recovery codes in a secure, accessible location.
                  </span>
                </label>

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={!savedCodesConfirmed}
                    onClick={() => {
                      setShowSetupModal(false);
                      showNotice("Two-factor authentication is active.");
                    }}
                    className="h-9 px-6 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 disabled:opacity-40"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* NEW RECOVERY CODES MODAL (AFTER REGENERATION) */}
      {newRegenCodes && (
        <div className="fixed inset-0 z-50 bg-tv-ink/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-tv-sheet border border-tv-rule rounded-panel max-w-lg w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150">
            <h3 className="text-base font-semibold text-tv-ink mb-2">
              New Emergency Recovery Codes
            </h3>
            <p className="text-xs text-tv-slate mb-4">
              Your previous recovery codes are now invalid. Save these 10 new single-use codes:
            </p>

            <div className="grid grid-cols-2 gap-2 p-3 bg-tv-fog border border-tv-rule rounded font-mono text-xs mb-4">
              {newRegenCodes.map((c, i) => (
                <div key={i} className="py-1 px-2 bg-tv-sheet rounded border border-tv-rule text-center">
                  {c}
                </div>
              ))}
            </div>

            <div className="flex gap-2 mb-4">
              <button
                type="button"
                onClick={() => handleCopyCodes(newRegenCodes)}
                className="flex-1 h-8 px-3 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog flex items-center justify-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy All Codes
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCodes(newRegenCodes)}
                className="flex-1 h-8 px-3 border border-tv-rule rounded text-xs font-medium text-tv-ink hover:bg-tv-fog flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Download as .txt
              </button>
            </div>

            <label className="flex items-start gap-2.5 mb-4 cursor-pointer">
              <input
                type="checkbox"
                checked={regenConfirmed}
                onChange={(e) => setRegenConfirmed(e.target.checked)}
                className="w-4 h-4 mt-0.5 rounded border-tv-rule text-tv-ink focus:ring-0 cursor-pointer accent-tv-ink"
              />
              <span className="text-xs text-tv-slate select-none">
                I have securely saved these new recovery codes.
              </span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!regenConfirmed}
                onClick={() => setNewRegenCodes(null)}
                className="h-9 px-6 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 disabled:opacity-40"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP UP: DISABLE 2FA */}
      <StepUpModal
        isOpen={showDisableModal}
        title="Disable Two-Factor Authentication"
        description="Enter your 6-digit authenticator code or an emergency recovery code to disable 2FA."
        onConfirm={handleDisable2FA}
        onCancel={() => setShowDisableModal(false)}
      />

      {/* STEP UP: REGENERATE RECOVERY CODES */}
      <StepUpModal
        isOpen={showRegenModal}
        title="Regenerate Recovery Codes"
        description="Enter your 6-digit authenticator code to invalidate previous codes and generate 10 fresh ones."
        onConfirm={handleRegenerateCodes}
        onCancel={() => setShowRegenModal(false)}
      />
    </div>
  );
}

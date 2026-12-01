import React, { useState, useRef, useEffect } from "react";
import { ShieldAlert, RefreshCw, KeyRound, X } from "lucide-react";
import { totpApi } from "../lib/api";

export function StepUpModal({
  isOpen,
  title = "Security Verification",
  description = "Please confirm your identity with your authenticator code before continuing.",
  onConfirm,
  onCancel,
}) {
  const [digits, setDigits] = useState(["", "", "", "", "", ""]);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [isRecovery, setIsRecovery] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const inputRefs = useRef([]);

  useEffect(() => {
    if (isOpen) {
      setDigits(["", "", "", "", "", ""]);
      setRecoveryCode("");
      setIsRecovery(false);
      setError(null);
      setIsLoading(false);
      setTimeout(() => inputRefs.current[0]?.focus(), 100);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleDigitChange = (index, value) => {
    setError(null);
    const digit = value.replace(/[^\d]/g, "").slice(-1);
    setDigits((prev) => {
      const updated = [...prev];
      updated[index] = digit;
      if (digit && index === 5 && updated.every((d) => d !== "")) {
        handleSubmit(updated.join(""));
      }
      return updated;
    });

    if (digit && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index, e) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/[^\d]/g, "").slice(0, 6);
    if (!pasted) return;

    const newDigits = ["", "", "", "", "", ""];
    for (let i = 0; i < pasted.length; i++) {
      newDigits[i] = pasted[i];
    }
    setDigits(newDigits);

    if (pasted.length === 6) {
      handleSubmit(pasted);
    } else {
      inputRefs.current[Math.min(pasted.length, 5)]?.focus();
    }
  };

  const handleSubmit = async (codeOverride) => {
    const code = codeOverride || (isRecovery ? recoveryCode.trim() : digits.join(""));
    if (!code) {
      setError("Please enter your verification code.");
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const res = await totpApi.stepUp(code, isRecovery);
      if (res.step_up_token) {
        onConfirm(res.step_up_token);
      } else {
        setError("Failed to verify code.");
      }
    } catch (err) {
      setError(err.message || "Invalid verification code.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-tv-ink/40 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-tv-sheet border border-tv-rule rounded-panel max-w-md w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150">
        <button
          type="button"
          onClick={onCancel}
          className="absolute right-4 top-4 text-tv-slate hover:text-tv-ink"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 mb-3">
          <div className="w-10 h-10 rounded bg-tv-fog border border-tv-rule flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5 text-tv-ink" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-tv-ink">{title}</h3>
            <p className="text-xs text-tv-slate mt-0.5">{description}</p>
          </div>
        </div>

        {error && (
          <div className="my-3 p-2.5 rounded bg-tv-fault/10 border border-tv-fault/20 text-tv-fault text-xs">
            {error}
          </div>
        )}

        <div className="my-5">
          {!isRecovery ? (
            <div className="flex gap-2 justify-center py-2" onPaste={handlePaste}>
              {digits.map((digit, idx) => (
                <input
                  key={idx}
                  ref={(el) => {
                    inputRefs.current[idx] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  maxLength={1}
                  value={digit}
                  onChange={(e) => handleDigitChange(idx, e.target.value)}
                  onKeyDown={(e) => handleKeyDown(idx, e)}
                  className={`w-10 h-11 text-center text-lg font-semibold bg-tv-sheet border rounded text-tv-ink focus:outline-none focus:border-tv-ink tabular-nums ${
                    digit ? "border-tv-ink" : "border-tv-rule"
                  }`}
                />
              ))}
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-tv-slate mb-1">
                Emergency Recovery Code
              </label>
              <input
                type="text"
                autoFocus
                placeholder="xxxx-xxxx"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value)}
                className="w-full h-10 px-3 font-mono tracking-widest text-center bg-tv-sheet border border-tv-rule rounded text-sm text-tv-ink placeholder:text-tv-slate/40 focus:outline-none focus:border-tv-ink"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between text-xs mb-4">
          <button
            type="button"
            onClick={() => {
              setIsRecovery(!isRecovery);
              setError(null);
            }}
            className="text-tv-slate hover:text-tv-ink underline"
          >
            {isRecovery ? "Use 6-digit authenticator code" : "Use emergency recovery code"}
          </button>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isLoading}
            className="flex-1 h-9 px-3 border border-tv-rule rounded text-xs font-medium text-tv-slate hover:text-tv-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => handleSubmit()}
            disabled={isLoading || (!isRecovery && digits.some((d) => !d)) || (isRecovery && !recoveryCode.trim())}
            className="flex-1 h-9 bg-tv-ink text-tv-sheet rounded text-xs font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
          >
            {isLoading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              "Confirm & Proceed"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

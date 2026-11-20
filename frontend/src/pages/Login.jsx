import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AsYouType, parsePhoneNumberFromString } from "libphonenumber-js";
import { QRCodeSVG } from "qrcode.react";
import { Eye, EyeOff, ArrowLeft, RefreshCw, CheckCircle2, ShieldAlert } from "lucide-react";
import { COUNTRIES, DEFAULT_COUNTRY } from "../lib/countries";
import { authApi } from "../lib/api";
import { useAuth } from "../lib/auth-context";

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextUrl = searchParams.get("next") || "/drive";
  const { user, refreshUser } = useAuth();

  useEffect(() => {
    if (user) {
      navigate(nextUrl, { replace: true });
    }
  }, [user, nextUrl, navigate]);

  // State Machine: "phone" | "code" | "2fa" | "qr" | "setting_up"
  const [step, setStep] = useState("phone");

  // State 1: Phone
  const [selectedCountry, setSelectedCountry] = useState(DEFAULT_COUNTRY);
  const [rawPhone, setRawPhone] = useState("");
  const [formattedPhone, setFormattedPhone] = useState("");
  const [isPhoneValid, setIsPhoneValid] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(true);

  // State 2: Code
  const [codeDigits, setCodeDigits] = useState(["", "", "", "", ""]);
  const [resendCountdown, setResendCountdown] = useState(60);
  const digitInputRefs = useRef([]);

  // State 3: 2FA Password
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // State 4: QR
  const [qrId, setQrId] = useState(null);
  const [qrTokenUrl, setQrTokenUrl] = useState(null);
  const [qrExpired, setQrExpired] = useState(false);

  // Status & errors
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  // Country auto-detect
  useEffect(() => {
    try {
      const locale = navigator.language;
      const countryCode = locale.split("-")[1]?.toUpperCase();
      if (countryCode) {
        const found = COUNTRIES.find((c) => c.code === countryCode);
        if (found) setSelectedCountry(found);
      }
    } catch {
      // fallback
    }
  }, []);

  const handlePhoneChange = (val) => {
    setErrorMessage(null);
    const cleaned = val.replace(/[^\d]/g, "");
    setRawPhone(cleaned);

    const asYouType = new AsYouType(selectedCountry.code);
    const formatted = asYouType.input(cleaned);
    setFormattedPhone(formatted);

    const fullNumber = `${selectedCountry.dialCode}${cleaned}`;
    const parsed = parsePhoneNumberFromString(fullNumber);
    setIsPhoneValid(!!parsed?.isValid());
  };

  const getFullPhoneNumber = () => `${selectedCountry.dialCode}${rawPhone}`;

  // Step 1: Send Code
  const handleSendCode = async (e) => {
    if (e) e.preventDefault();
    if (!isPhoneValid) return;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const fullPhone = getFullPhoneNumber();
      const res = await authApi.sendCode(fullPhone);
      setStep("code");
      setResendCountdown(res.resend_after || 60);
      setTimeout(() => {
        digitInputRefs.current[0]?.focus();
      }, 100);
    } catch (err) {
      setErrorMessage(err.message || "Failed to send code. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  // Step 2: Handle Digit Box Inputs
  const handleDigitChange = (index, value) => {
    setErrorMessage(null);
    const digit = value.replace(/[^\d]/g, "").slice(-1);
    setCodeDigits((prev) => {
      const updated = [...prev];
      updated[index] = digit;
      if (digit && index === 4 && updated.every((d) => d !== "")) {
        submitCode(updated.join(""));
      }
      return updated;
    });

    if (digit && index < 4) {
      digitInputRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitKeyDown = (index, e) => {
    if (e.key === "Backspace" && !codeDigits[index] && index > 0) {
      digitInputRefs.current[index - 1]?.focus();
    }
  };

  const handleDigitPaste = (e) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/[^\d]/g, "").slice(0, 5);
    if (!pasted) return;

    const newDigits = ["", "", "", "", ""];
    for (let i = 0; i < pasted.length; i++) {
      newDigits[i] = pasted[i];
    }
    setCodeDigits(newDigits);

    if (pasted.length === 5) {
      submitCode(pasted);
    } else {
      digitInputRefs.current[Math.min(pasted.length, 4)]?.focus();
    }
  };

  const submitCode = async (fullCode) => {
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const fullPhone = getFullPhoneNumber();
      const res = await authApi.verifyCode(fullPhone, fullCode, keepSignedIn);

      if (res.needs_2fa) {
        setStep("2fa");
      } else if (res.success || res.access_token) {
        finishLogin();
      }
    } catch (err) {
      setErrorMessage(err.message || "Invalid or expired code. Please verify and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  // Step 3: Verify 2FA Password
  const handleVerify2FA = async (e) => {
    e.preventDefault();
    if (!password) {
      setErrorMessage("Please enter your 2-Step Verification password.");
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const fullPhone = step === "qr" ? undefined : getFullPhoneNumber();
      await authApi.verify2FA(password, fullPhone, qrId || undefined, keepSignedIn);
      finishLogin();
    } catch (err) {
      setErrorMessage(err.message || "Incorrect password. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  // Step 4: QR Login
  const startQRFlow = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    setQrExpired(false);
    setStep("qr");

    try {
      const res = await authApi.startQR();
      setQrId(res.qr_id);
      setQrTokenUrl(res.token_url);
    } catch (err) {
      setErrorMessage(err.message || "Failed to generate QR code.");
    } finally {
      setIsLoading(false);
    }
  };

  // Poll QR status
  useEffect(() => {
    let timer = null;
    if (step === "qr" && qrId && !qrExpired) {
      timer = setInterval(async () => {
        try {
          const res = await authApi.checkQR(qrId);
          if (res.done) {
            clearInterval(timer);
            if (res.needs_2fa) {
              setStep("2fa");
            } else {
              finishLogin();
            }
          }
        } catch {
          clearInterval(timer);
          setQrExpired(true);
        }
      }, 2000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [step, qrId, qrExpired, keepSignedIn]);

  const finishLogin = async () => {
    setStep("setting_up");
    await refreshUser();
    setTimeout(() => {
      navigate(nextUrl, { replace: true });
    }, 1200);
  };

  return (
    <div className="min-h-screen bg-fog flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-4xl bg-sheet border border-rule rounded-panel overflow-hidden shadow-sm grid grid-cols-1 md:grid-cols-12">
        {/* Left Column: Form Column */}
        <div className="md:col-span-7 p-6 sm:p-10 flex flex-col justify-between border-b md:border-b-0 md:border-r border-rule">
          <div>
            <div className="flex items-center justify-between mb-8">
              <div>
                <span className="text-xs font-semibold tracking-wide text-slate">TELEVAULT</span>
                <h1 className="text-xl font-semibold text-ink mt-0.5">Sign in to your archive</h1>
              </div>

              {step !== "phone" && step !== "setting_up" && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setStep("phone");
                  }}
                  className="text-xs text-slate hover:text-ink flex items-center gap-1 transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
              )}
            </div>

            {/* Error Banner */}
            {errorMessage && (
              <div className="mb-6 p-3 rounded-input bg-fault/10 border border-fault/20 text-fault text-xs flex items-start gap-2">
                <span className="font-medium">•</span>
                <span>{errorMessage}</span>
              </div>
            )}

            {/* STATE 1: PHONE */}
            {step === "phone" && (
              <form onSubmit={handleSendCode} className="space-y-5">
                <div>
                  <label className="block text-xs font-medium text-slate mb-1.5">Phone number</label>
                  <div className="flex gap-2">
                    <div className="relative">
                      <select
                        value={selectedCountry.code}
                        onChange={(e) => {
                          const c = COUNTRIES.find((x) => x.code === e.target.value);
                          if (c) setSelectedCountry(c);
                        }}
                        className="h-10 px-2.5 bg-sheet border border-rule rounded-input text-xs text-ink focus:outline-none focus:border-ink cursor-pointer"
                      >
                        {COUNTRIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.flag} {c.dialCode} ({c.name})
                          </option>
                        ))}
                      </select>
                    </div>

                    <input
                      type="tel"
                      autoFocus
                      placeholder="98765 43210"
                      value={formattedPhone}
                      onChange={(e) => handlePhoneChange(e.target.value)}
                      className="flex-1 h-10 px-3 bg-sheet border border-rule rounded-input text-sm text-ink placeholder:text-slate/40 focus:outline-none focus:border-ink tabular-nums"
                    />
                  </div>
                  <p className="mt-2 text-xs text-slate">
                    We send the code to your Telegram app, not by SMS.
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="checkbox"
                    id="keepSignedIn"
                    checked={keepSignedIn}
                    onChange={(e) => setKeepSignedIn(e.target.checked)}
                    className="w-4 h-4 rounded border-rule text-ink focus:ring-0 cursor-pointer accent-ink"
                  />
                  <label htmlFor="keepSignedIn" className="text-xs text-slate cursor-pointer select-none">
                    Keep me signed in on this device
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={isLoading || !isPhoneValid}
                  className="w-full h-10 bg-ink text-sheet rounded-btn text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isLoading ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    "Send code"
                  )}
                </button>

                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={startQRFlow}
                    disabled={isLoading}
                    className="text-xs text-slate hover:text-ink transition-colors underline decoration-rule hover:decoration-ink underline-offset-4"
                  >
                    Sign in with QR code
                  </button>
                </div>
              </form>
            )}

            {/* STATE 2: CODE */}
            {step === "code" && (
              <div className="space-y-6">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-medium text-slate">
                      Enter the 5-digit code sent to your Telegram app
                    </label>
                    <button
                      type="button"
                      onClick={() => setStep("phone")}
                      className="text-xs text-slate hover:text-ink underline"
                    >
                      Edit {getFullPhoneNumber()}
                    </button>
                  </div>

                  <div className="flex gap-2.5 justify-center py-3" onPaste={handleDigitPaste}>
                    {codeDigits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          digitInputRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={1}
                        value={digit}
                        onChange={(e) => handleDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                        className="w-11 h-12 text-center text-lg font-semibold bg-sheet border border-rule rounded-input text-ink focus:outline-none focus:border-ink tabular-nums"
                      />
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs pt-2">
                  <span className="text-slate">Didn&apos;t receive code?</span>
                  {resendCountdown > 0 ? (
                    <span className="text-slate tabular-nums">
                      Resend in {resendCountdown}s
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSendCode()}
                      disabled={isLoading}
                      className="text-ink font-medium hover:underline"
                    >
                      Resend code
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* STATE 3: 2FA PASSWORD */}
            {step === "2fa" && (
              <form onSubmit={handleVerify2FA} className="space-y-5">
                <div>
                  <label className="block text-xs font-medium text-slate mb-1.5">
                    Two-step verification password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      autoFocus
                      placeholder="Enter your Telegram cloud password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-10 pl-3 pr-10 bg-sheet border border-rule rounded-input text-sm text-ink placeholder:text-slate/40 focus:outline-none focus:border-ink"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-2.5 text-slate hover:text-ink"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading || !password}
                  className="w-full h-10 bg-ink text-sheet rounded-btn text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isLoading ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    "Verify password"
                  )}
                </button>
              </form>
            )}

            {/* STATE 4: QR CODE */}
            {step === "qr" && (
              <div className="space-y-5 text-center">
                <p className="text-xs text-slate">
                  Open Telegram on your phone, go to <strong>Settings &gt; Devices &gt; Link Desktop Device</strong>, then scan this QR code:
                </p>

                <div className="flex justify-center py-2">
                  <div className="p-4 bg-sheet border border-rule rounded-panel shadow-xs relative">
                    {qrTokenUrl ? (
                      <QRCodeSVG value={qrTokenUrl} size={180} level="M" />
                    ) : (
                      <div className="w-44 h-44 flex items-center justify-center">
                        <RefreshCw className="w-6 h-6 animate-spin text-slate" />
                      </div>
                    )}

                    {qrExpired && (
                      <div className="absolute inset-0 bg-sheet/95 backdrop-blur-xs rounded-panel flex flex-col items-center justify-center p-4">
                        <p className="text-xs font-medium text-ink mb-2">QR code expired</p>
                        <button
                          type="button"
                          onClick={startQRFlow}
                          className="px-3 py-1.5 bg-ink text-sheet rounded-btn text-xs"
                        >
                          Refresh QR
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* SETTING UP */}
            {step === "setting_up" && (
              <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
                <CheckCircle2 className="w-10 h-10 text-ink animate-bounce" />
                <h3 className="text-sm font-semibold text-ink">Setting up your storage</h3>
                <p className="text-xs text-slate max-w-xs">
                  Connecting to your private Telegram channel archive...
                </p>
              </div>
            )}
          </div>

          {/* Dedicated Account Security Note */}
          <div className="mt-8 pt-4 border-t border-rule text-[11px] text-slate space-y-1">
            <div className="flex items-center gap-1.5 text-slate font-medium">
              <ShieldAlert className="w-3.5 h-3.5 text-slate" />
              <span>Security Recommendation</span>
            </div>
            <p>
              We recommend using a dedicated secondary Telegram account for archive storage rather than your primary personal messaging account.
            </p>
          </div>
        </div>

        {/* Right Column: Quiet Info Column */}
        <div className="md:col-span-5 bg-fog/50 p-6 sm:p-10 flex flex-col justify-between">
          <div className="space-y-6">
            <span className="text-[11px] uppercase tracking-wider text-slate font-semibold">
              How TeleVault Works
            </span>

            <div className="space-y-5 text-xs text-slate">
              <div className="space-y-1">
                <p className="font-semibold text-ink">1. Stored in your private channel</p>
                <p>
                  Files are uploaded as original, uncompressed documents directly into your private Telegram storage channel.
                </p>
              </div>

              <div className="space-y-1">
                <p className="font-semibold text-ink">2. The server keeps only the index</p>
                <p>
                  Your folder structure, metadata, and SHA-256 fingerprints are cached in an encrypted SQLite database.
                </p>
              </div>

              <div className="space-y-1">
                <p className="font-semibold text-ink">3. Full access control</p>
                <p>
                  You can sign out other devices anytime from Telegram Settings &gt; Devices. Your data stays under your control.
                </p>
              </div>
            </div>
          </div>

          <div className="pt-6 border-t border-rule text-[11px] text-slate">
            TeleVault Archive • Original Quality Storage
          </div>
        </div>
      </div>
    </div>
  );
}


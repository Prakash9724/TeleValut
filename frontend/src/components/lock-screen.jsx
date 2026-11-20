import React, { useState, useEffect } from "react";
import { autoLockManager } from "../lib/preferences";
import { useAuth } from "../lib/auth-context";
import { Lock, ArrowRight, LogOut } from "lucide-react";

/**
 * TeleVault Lock Screen Overlay
 * Appears when auto-lock idle threshold is reached.
 */
export function LockScreen() {
  const [isLocked, setIsLocked] = useState(autoLockManager.isLocked());
  const { user, logout } = useAuth();

  useEffect(() => {
    return autoLockManager.subscribe((locked) => {
      setIsLocked(locked);
    });
  }, []);

  if (!isLocked) return null;

  const handleUnlock = () => {
    // If user is already authenticated in context, resume session
    if (user) {
      autoLockManager.unlock();
    } else {
      // Re-authenticate via login route
      window.location.href = "/login";
    }
  };

  const handleSwitchAccount = () => {
    autoLockManager.unlock();
    logout();
    window.location.href = "/login";
  };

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
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Application Locked"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center p-4 bg-tv-fog text-tv-ink select-none"
    >
      <div className="w-full max-w-sm bg-tv-sheet border border-tv-rule rounded p-8 shadow-sm text-center">
        {/* Padlock Icon */}
        <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-tv-fog border border-tv-rule flex items-center justify-center text-tv-ink">
          <Lock className="w-5 h-5 text-tv-slate" />
        </div>

        <h1 className="text-lg font-semibold text-tv-ink mb-1">TeleVault is Locked</h1>
        <p className="text-xs text-tv-slate mb-6">
          Your vault was locked due to inactivity. Confirm your identity to resume.
        </p>

        {/* User Badge */}
        <div className="flex items-center justify-center gap-3 p-3 bg-tv-fog border border-tv-rule rounded mb-6 text-left">
          <div className="w-9 h-9 rounded bg-tv-ink text-tv-sheet text-xs font-semibold flex items-center justify-center shrink-0">
            {initials || "TV"}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-tv-ink truncate">{displayName}</div>
            <div className="text-xs text-tv-slate font-mono truncate">
              {user?.phone_number || "Active Session"}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            onClick={handleUnlock}
            className="w-full h-10 px-4 flex items-center justify-center gap-2 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 transition-opacity"
          >
            <span>Unlock Vault</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleSwitchAccount}
            className="w-full h-9 px-4 flex items-center justify-center gap-2 border border-tv-rule text-tv-slate text-xs font-medium rounded hover:bg-tv-fog transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign in with another account</span>
          </button>
        </div>
      </div>
    </div>
  );
}


import React, { useState, useEffect } from "react";
import { WifiOff, AlertTriangle, Clock } from "lucide-react";

/**
 * Offline & System Status Banner
 * Handles network disconnection, slow connection warning, and Telegram FLOOD_WAIT countdown.
 */
export function OfflineBanner() {
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [floodWaitSeconds, setFloodWaitSeconds] = useState(0);
  const [isSlowNetwork, setIsSlowNetwork] = useState(false);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    // Network connection inspection if available
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn) {
      const checkConnection = () => {
        setIsSlowNetwork(conn.effectiveType === "slow-2g" || conn.effectiveType === "2g");
      };
      checkConnection();
      conn.addEventListener?.("change", checkConnection);
    }

    // Custom Telegram FLOOD_WAIT event listener
    const handleFloodWait = (e) => {
      const seconds = Number(e.detail?.seconds) || 0;
      if (seconds > 0) {
        setFloodWaitSeconds(seconds);
      }
    };
    window.addEventListener("televault-flood-wait", handleFloodWait);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("televault-flood-wait", handleFloodWait);
    };
  }, []);

  // Countdown timer for FLOOD_WAIT
  useEffect(() => {
    if (floodWaitSeconds <= 0) return;
    const interval = setInterval(() => {
      setFloodWaitSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [floodWaitSeconds]);

  if (!isOffline && floodWaitSeconds <= 0 && !isSlowNetwork) {
    return null;
  }

  return (
    <aside aria-label="Network status banner" className="sticky top-0 z-40 w-full transition-all">
      {/* Offline Alert */}
      {isOffline && (
        <div className="bg-tv-fault text-white px-4 py-2 text-xs flex items-center justify-center gap-2 font-medium">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>You are currently offline. Changes will sync when network is restored.</span>
        </div>
      )}

      {/* FLOOD_WAIT Rate Limit Countdown */}
      {!isOffline && floodWaitSeconds > 0 && (
        <div className="bg-tv-marigold text-tv-ink px-4 py-2 text-xs flex items-center justify-center gap-2 font-medium">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>
            Telegram rate limit reached (FLOOD_WAIT). Resuming automatically in{" "}
            <strong className="font-mono">{floodWaitSeconds}s</strong>...
          </span>
        </div>
      )}

      {/* Slow Network Warning */}
      {!isOffline && floodWaitSeconds <= 0 && isSlowNetwork && (
        <div className="bg-tv-fog border-b border-tv-rule text-tv-slate px-4 py-1.5 text-xs flex items-center justify-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-tv-marigold shrink-0" />
          <span>Slow network connection detected. Loading and streaming may take longer.</span>
        </div>
      )}
    </aside>
  );
}


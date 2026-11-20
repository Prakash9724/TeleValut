import React, { useEffect } from "react";
import { X, Command } from "lucide-react";

/**
 * Keyboard Shortcuts Dialog
 * Triggered by pressing '?' (Shift + /) anywhere in the app.
 */
export function KeyboardShortcutsDialog({ isOpen, onClose }) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sections = [
    {
      title: "Navigation (Two-Key Sequence)",
      items: [
        { keys: ["G", "D"], label: "Go to My Files" },
        { keys: ["G", "P"], label: "Go to Photos" },
        { keys: ["G", "R"], label: "Go to Recent" },
        { keys: ["G", "F"], label: "Go to Favorites" },
        { keys: ["G", "S"], label: "Go to Shared" },
        { keys: ["G", "T"], label: "Go to Trash" },
        { keys: ["G", "E"], label: "Go to Settings" },
      ],
    },
    {
      title: "Global & Search",
      items: [
        { keys: ["⌘/Ctrl", "K"], label: "Open Command Palette" },
        { keys: ["/"], label: "Quick search in current folder" },
        { keys: ["?"], label: "Show keyboard shortcuts" },
        { keys: ["Esc"], label: "Close dialog or preview" },
      ],
    },
    {
      title: "File Operations",
      items: [
        { keys: ["Space"], label: "Open full-screen preview" },
        { keys: ["F2"], label: "Inline rename" },
        { keys: ["Del"], label: "Move selected to trash" },
        { keys: ["⌘/Ctrl", "A"], label: "Select all items" },
        { keys: ["V"], label: "Toggle List / Grid view" },
        { keys: ["I"], label: "Toggle Details panel" },
      ],
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-tv-sheet border border-tv-rule rounded shadow-2xl p-6 overflow-hidden max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-tv-rule mb-4">
          <div className="flex items-center gap-2">
            <Command className="w-4 h-4 text-tv-slate" />
            <h2 id="shortcuts-dialog-title" className="text-sm font-semibold text-tv-ink">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded text-tv-slate hover:text-tv-ink hover:bg-tv-fog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Shortcuts Content */}
        <div className="overflow-y-auto space-y-6 pr-1">
          {sections.map((sec) => (
            <div key={sec.title}>
              <h3 className="text-xs font-semibold text-tv-slate uppercase tracking-wider mb-2.5">
                {sec.title}
              </h3>
              <div className="divide-y divide-tv-rule/40 border border-tv-rule rounded bg-tv-fog/40">
                {sec.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between px-3 py-2 text-xs"
                  >
                    <span className="text-tv-ink font-normal">{item.label}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k, kIdx) => (
                        <kbd
                          key={kIdx}
                          className="px-2 py-0.5 text-[11px] font-mono font-medium text-tv-ink bg-tv-sheet border border-tv-rule rounded shadow-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="pt-4 mt-4 border-t border-tv-rule flex justify-between items-center text-[11px] text-tv-slate">
          <span>Press <kbd className="px-1 border border-tv-rule rounded font-mono">Esc</kbd> to dismiss</span>
          <span>TeleVault Shortcuts</span>
        </div>
      </div>
    </div>
  );
}


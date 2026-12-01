import React, { useState, useEffect, useRef } from "react";

/**
 * Reusable accessible confirmation dialog with optional typed confirmation requirement.
 */
export function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  isDestructive = false,
  typedConfirmationPrompt = null, // string that user must type to enable confirm button
  checkboxLabel = null,
  checkboxChecked = false,
  onCheckboxChange = null,
  onConfirm,
  onCancel,
}) {
  const [typedInput, setTypedInput] = useState("");
  const inputRef = useRef(null);
  const cancelBtnRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setTypedInput("");
      const timer = setTimeout(() => {
        if (typedConfirmationPrompt && inputRef.current) {
          inputRef.current.focus();
        } else if (cancelBtnRef.current) {
          cancelBtnRef.current.focus();
        }
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen, typedConfirmationPrompt]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const isConfirmedAllowed = typedConfirmationPrompt
    ? typedInput.trim().toUpperCase() === typedConfirmationPrompt.toUpperCase()
    : true;

  const handleFormSubmit = (e) => {
    e.preventDefault();
    if (isConfirmedAllowed) {
      onConfirm();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
    >
      <div
        className="w-full max-w-md bg-tv-sheet border border-tv-rule rounded p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-dialog-title" className="text-base font-semibold text-tv-ink mb-2">
          {title}
        </h2>
        {description && <div className="text-sm text-tv-slate mb-4 leading-relaxed">{description}</div>}

        <form onSubmit={handleFormSubmit}>
          {typedConfirmationPrompt && (
            <div className="mb-5">
              <label className="block text-xs font-medium text-tv-slate mb-1.5">
                Type <span className="font-mono font-bold text-tv-ink">{typedConfirmationPrompt}</span> to confirm:
              </label>
              <input
                ref={inputRef}
                type="text"
                value={typedInput}
                onChange={(e) => setTypedInput(e.target.value)}
                placeholder={typedConfirmationPrompt}
                className="w-full h-9 px-3 text-sm bg-tv-fog border border-tv-rule rounded text-tv-ink focus:outline-none focus:border-tv-ink font-mono"
              />
            </div>
          )}

          {checkboxLabel && (
            <div className="mb-4 flex items-center gap-2">
              <input
                id="confirm-dialog-checkbox"
                type="checkbox"
                checked={checkboxChecked}
                onChange={(e) => onCheckboxChange?.(e.target.checked)}
                className="w-4 h-4 rounded border-rule text-ink cursor-pointer accent-ink"
              />
              <label htmlFor="confirm-dialog-checkbox" className="text-xs text-tv-ink cursor-pointer select-none">
                {checkboxLabel}
              </label>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              ref={cancelBtnRef}
              type="button"
              onClick={onCancel}
              className="px-4 h-9 text-xs font-medium border border-tv-rule rounded text-tv-ink hover:bg-tv-fog transition-colors"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={!isConfirmedAllowed}
              className={`px-4 h-9 text-xs font-medium rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                isDestructive
                  ? "bg-tv-fault text-white hover:opacity-90"
                  : "bg-tv-ink text-tv-sheet hover:opacity-90"
              }`}
            >
              {confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}


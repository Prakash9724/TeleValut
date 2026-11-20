import React, { useEffect } from "react";
import { RotateCcw, X } from "lucide-react";

export function UndoToast({ action, onDismiss }) {
  useEffect(() => {
    if (!action) return;
    const timer = setTimeout(() => {
      onDismiss();
    }, 6000);
    return () => clearTimeout(timer);
  }, [action, onDismiss]);

  if (!action) return null;

  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 bg-ink text-sheet rounded-panel shadow-lg border border-rule/20 text-xs animate-in fade-in slide-in-from-bottom-2 duration-150">
      <span className="font-medium">{action.message}</span>
      <div className="flex items-center gap-2 border-l border-sheet/20 pl-2">
        <button
          type="button"
          onClick={() => {
            action.onUndo();
            onDismiss();
          }}
          className="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sheet/10 font-semibold text-sheet transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Undo</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded hover:bg-sheet/10 text-sheet/70 hover:text-sheet transition-colors"
          title="Dismiss"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}


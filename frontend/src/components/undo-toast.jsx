import React, { useEffect } from "react";
import { RotateCcw, X } from "lucide-react";
import { m, AnimatePresence, getToastTransition } from "../lib/motion";

export function UndoToast({ action, onDismiss }) {
  useEffect(() => {
    if (!action) return;
    const timer = setTimeout(() => {
      onDismiss();
    }, 6000);
    return () => clearTimeout(timer);
  }, [action, onDismiss]);

  return (
    <AnimatePresence>
      {action && (
        <m.div
          key="undo-toast"
          {...getToastTransition()}
          drag="y"
          dragConstraints={{ top: 0, bottom: 50 }}
          onDragEnd={(e, info) => {
            if (info.offset.y > 20) onDismiss();
          }}
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 bg-ink text-sheet rounded-panel shadow-lg border border-rule/20 text-xs cursor-grab active:cursor-grabbing"
        >
          <span className="font-medium">{action.message}</span>
          <div className="flex items-center gap-2 border-l border-sheet/20 pl-2">
            <button
              type="button"
              onClick={() => {
                action.onUndo?.();
                onDismiss();
              }}
              className="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sheet/10 font-semibold text-sheet transition-colors btn-press"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Undo</span>
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="p-1 rounded hover:bg-sheet/10 text-sheet/70 hover:text-sheet transition-colors icon-press"
              title="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </m.div>
      )}
    </AnimatePresence>
  );
}

import React, { useState, useId } from "react";

/**
 * Lightweight, accessible tooltip component following TeleVault design system.
 */
export function Tooltip({ text, children, position = "top" }) {
  const [isVisible, setIsVisible] = useState(false);
  const id = useId();

  if (!text) return <>{children}</>;

  const positionClasses = {
    top: "bottom-full left-1/2 -translate-x-1/2 mb-1.5",
    bottom: "top-full left-1/2 -translate-x-1/2 mt-1.5",
    left: "right-full top-1/2 -translate-y-1/2 mr-1.5",
    right: "left-full top-1/2 -translate-y-1/2 ml-1.5",
  };

  return (
    <div
      className="relative inline-flex items-center"
      onMouseEnter={() => setIsVisible(true)}
      onMouseLeave={() => setIsVisible(false)}
      onFocus={() => setIsVisible(true)}
      onBlur={() => setIsVisible(false)}
    >
      <div aria-describedby={isVisible ? id : undefined}>{children}</div>
      {isVisible && (
        <div
          id={id}
          role="tooltip"
          className={`absolute ${positionClasses[position] || positionClasses.top} z-50 pointer-events-none px-2 py-1 text-[11px] font-medium text-tv-sheet bg-tv-ink rounded whitespace-nowrap shadow-sm border border-tv-rule/40`}
        >
          {text}
        </div>
      )}
    </div>
  );
}


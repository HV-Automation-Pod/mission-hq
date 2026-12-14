"use client";

import { C } from "./theme";

/**
 * The tooltip, everywhere. Our own, because the browser's `title=` waits a
 * second or two, cannot be styled, ignores the design, and never appears on a
 * touch screen. Several of the explanations in this app are the only place a
 * rule is written down, so they have to actually show up.
 *
 * Lives in `group`/`group-hover` rather than React state so that hovering a row
 * of them costs no re-renders. It also shows on KEYBOARD focus only (`:focus-visible`):
 * a mouse click focuses a button too, and showing on any focus left the tooltip
 * stuck open after every click.
 */
export function Tooltip({
  label, shortcut, side = "top", align = "center", width, className, style, children,
}: {
  label: React.ReactNode;
  shortcut?: string;
  /** Flip it below the target when the target sits near the top of a scroll
   *  container, where a tooltip above would be clipped by the overflow. */
  side?: "top" | "bottom";
  /** "end" lines the tooltip up with the target's right edge instead of centring
   *  it, for a target at the edge of a scroll container or the screen, where a
   *  centred tooltip would hang out past it and be cut off. */
  align?: "center" | "end";
  /** Give a sentence-length explanation a width so it wraps instead of
   *  stretching off the side of the screen. */
  width?: number;
  /** Classes for the WRAPPER, for when the tooltip has to behave as a grid or
   *  flex child, such as `w-full` so a calendar cell still fills its track. */
  className?: string;
  /** Inline style for the WRAPPER: a proportional bar segment sets its flex-grow here. */
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const below = side === "bottom";
  return (
    <span className={`group relative inline-flex ${className ?? ""}`} style={style}>
      {children}
      <span role="tooltip"
        className={`pointer-events-none opacity-0 scale-95 group-hover:opacity-100 group-hover:scale-100 group-has-[:focus-visible]:opacity-100 group-has-[:focus-visible]:scale-100 absolute ${align === "end" ? "right-0" : "left-1/2 -translate-x-1/2"} z-[90] transition-[opacity,transform] duration-150 delay-100 ${below ? "top-full mt-2" : "bottom-full mb-2"}`}>
        <span className={`flex items-center gap-2 rounded-lg px-2.5 py-2 relative ${width ? "" : "whitespace-nowrap"}`}
          style={{ background: C.text, color: "#F7F8F5", boxShadow: "0 8px 24px rgba(23,43,44,0.25)", width: width ? `${width}px` : undefined }}>
          <span className="text-[11px] font-medium leading-snug text-left">{label}</span>
          {shortcut && (
            <kbd className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded leading-none flex-shrink-0" style={{ background: "#2A4243", color: "#CFE0DC", border: "1px solid #3A5758" }}>{shortcut}</kbd>
          )}
          {/* A soft notch: its curve runs out of the box's own edge, with no seam and no sharp corner. */}
          <svg aria-hidden width="18" height="7" viewBox="0 0 18 7" className={`absolute ${align === "end" ? "right-3" : "left-1/2 -translate-x-1/2"} ${below ? "bottom-full" : "top-full"}`}
            style={{ transform: below ? `${align === "end" ? "" : "translateX(-50%) "}scaleY(-1)` : undefined, marginTop: below ? 0 : -0.5, marginBottom: below ? -0.5 : 0 }}>
            <path d="M0 0 C5 0 6.2 7 9 7 C11.8 7 13 0 18 0 Z" fill={C.text} />
          </svg>
        </span>
      </span>
    </span>
  );
}

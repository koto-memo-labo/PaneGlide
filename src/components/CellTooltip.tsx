import { useLayoutEffect, useRef, useState } from "react";
import { CellTooltipState } from "../types/file";

interface CellTooltipProps {
  tooltip: CellTooltipState;
}

const VIEWPORT_PADDING = 8;
const TOOLTIP_OFFSET_Y = 6;

/** 見切れセルの全文を画面端クランプ・上下自動反転付きで表示するカスタムツールチップ */
export function CellTooltip({ tooltip }: CellTooltipProps) {
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<{
    left: number;
    top: number;
    forTooltip: CellTooltipState | null;
  }>({
    left: 0,
    top: 0,
    forTooltip: null,
  });

  useLayoutEffect(() => {
    const element = tooltipRef.current;
    if (!element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    const { anchorRect } = tooltip;

    const maxLeft = Math.max(
      VIEWPORT_PADDING,
      window.innerWidth - rect.width - VIEWPORT_PADDING,
    );
    const left = Math.min(Math.max(VIEWPORT_PADDING, anchorRect.left), maxLeft);

    const belowTop = anchorRect.bottom + TOOLTIP_OFFSET_Y;
    const fitsBelow =
      belowTop + rect.height <= window.innerHeight - VIEWPORT_PADDING;
    const aboveTop = anchorRect.top - rect.height - TOOLTIP_OFFSET_Y;
    const preferredTop = fitsBelow ? belowTop : aboveTop;

    const maxTop = Math.max(
      VIEWPORT_PADDING,
      window.innerHeight - rect.height - VIEWPORT_PADDING,
    );
    const top = Math.min(Math.max(VIEWPORT_PADDING, preferredTop), maxTop);

    setLayout({
      left,
      top,
      forTooltip: tooltip,
    });
  }, [tooltip]);

  const isPositioned = layout.forTooltip === tooltip;

  return (
    <div
      ref={tooltipRef}
      className="cell-tooltip"
      role="tooltip"
      style={{
        left: `${layout.left}px`,
        top: `${layout.top}px`,
        visibility: isPositioned ? "visible" : "hidden",
      }}
    >
      {tooltip.text}
    </div>
  );
}

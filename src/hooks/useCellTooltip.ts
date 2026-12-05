import { useCallback, useEffect, useRef, useState } from "react";
import { CellTooltipState } from "../types/file";

const TOOLTIP_SHOW_DELAY_MS = 350;
const TRUNCATION_TOLERANCE_PX = 1;

interface UseCellTooltipOptions {
  disabled: boolean;
}

function isElementTruncated(element: HTMLElement): boolean {
  return element.scrollWidth - element.clientWidth > TRUNCATION_TOLERANCE_PX;
}

/** ファイル一覧の見切れセル用カスタムツールチップの表示・遅延・自動クローズを管理するフック */
export function useCellTooltip({ disabled }: UseCellTooltipOptions) {
  const [tooltip, setTooltip] = useState<CellTooltipState | null>(null);

  const timerRef = useRef<number | null>(null);
  const hoveredCellRef = useRef<HTMLElement | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const tooltipVisibleRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideTooltip = useCallback(() => {
    clearTimer();
    hoveredCellRef.current = null;
    if (tooltipVisibleRef.current) {
      tooltipVisibleRef.current = false;
      setTooltip(null);
    }
  }, [clearTimer]);

  const handleCellMouseEnter = useCallback(
    (
      cellElement: HTMLElement,
      textElement: HTMLElement | null,
      text: string,
    ) => {
      clearTimer();

      if (
        disabledRef.current ||
        text.length === 0 ||
        textElement === null ||
        !isElementTruncated(textElement)
      ) {
        hideTooltip();
        return;
      }

      if (tooltipVisibleRef.current) {
        tooltipVisibleRef.current = false;
        setTooltip(null);
      }

      hoveredCellRef.current = cellElement;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;

        if (disabledRef.current || hoveredCellRef.current !== cellElement) {
          return;
        }
        if (!cellElement.isConnected || !textElement.isConnected) {
          return;
        }
        if (!isElementTruncated(textElement)) {
          return;
        }

        const rect = cellElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return;
        }

        tooltipVisibleRef.current = true;
        setTooltip({
          text,
          anchorRect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
        });
      }, TOOLTIP_SHOW_DELAY_MS);
    },
    [clearTimer, hideTooltip],
  );

  const handleCellMouseLeave = useCallback(
    (cellElement: HTMLElement) => {
      if (
        hoveredCellRef.current === cellElement ||
        hoveredCellRef.current === null
      ) {
        hideTooltip();
      }
    },
    [hideTooltip],
  );

  useEffect(() => {
    if (disabled) {
      hideTooltip();
    }
  }, [disabled, hideTooltip]);

  useEffect(() => {
    const handleDismiss = () => {
      if (
        timerRef.current !== null ||
        tooltipVisibleRef.current ||
        hoveredCellRef.current !== null
      ) {
        hideTooltip();
      }
    };

    window.addEventListener("scroll", handleDismiss, true);
    window.addEventListener("wheel", handleDismiss, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointerdown", handleDismiss, true);
    window.addEventListener("mousedown", handleDismiss, true);
    window.addEventListener("keydown", handleDismiss, true);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("resize", handleDismiss);

    return () => {
      window.removeEventListener("scroll", handleDismiss, true);
      window.removeEventListener("wheel", handleDismiss, true);
      window.removeEventListener("pointerdown", handleDismiss, true);
      window.removeEventListener("mousedown", handleDismiss, true);
      window.removeEventListener("keydown", handleDismiss, true);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("resize", handleDismiss);
      clearTimer();
    };
  }, [hideTooltip, clearTimer]);

  return {
    tooltip,
    handleCellMouseEnter,
    handleCellMouseLeave,
    hideTooltip,
  };
}

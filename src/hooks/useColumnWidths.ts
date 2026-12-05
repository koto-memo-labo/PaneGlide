import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ColumnKey, ColumnWidthConstraint, ColumnWidths } from "../types/file";
import { PaneId } from "../types/pane";

const STORAGE_KEY_PREFIX = "paneglide:column-widths:v1:";

export const COLUMN_KEYS: readonly ColumnKey[] = [
  "name",
  "modified",
  "kind",
  "size",
];

/** 列ごとの初期幅・最小幅・最大幅の制約 */
export const COLUMN_WIDTH_CONSTRAINTS: Record<ColumnKey, ColumnWidthConstraint> =
  {
    name: { defaultWidth: 280, minWidth: 120, maxWidth: 900 },
    modified: { defaultWidth: 145, minWidth: 100, maxWidth: 360 },
    kind: { defaultWidth: 120, minWidth: 80, maxWidth: 360 },
    size: { defaultWidth: 95, minWidth: 70, maxWidth: 240 },
  };

/** 初期列幅のデフォルト値 */
export const DEFAULT_COLUMN_WIDTHS: ColumnWidths = {
  name: COLUMN_WIDTH_CONSTRAINTS.name.defaultWidth,
  modified: COLUMN_WIDTH_CONSTRAINTS.modified.defaultWidth,
  kind: COLUMN_WIDTH_CONSTRAINTS.kind.defaultWidth,
  size: COLUMN_WIDTH_CONSTRAINTS.size.defaultWidth,
};

interface ActiveColumnResize {
  column: ColumnKey;
  pointerId: number;
  startX: number;
  startWidth: number;
  hasMoved: boolean;
}

interface UseColumnWidthsOptions {
  paneId: PaneId;
  disabled: boolean;
  onResizeStateChange?: (isResizing: boolean) => void;
}

function getStorageKey(paneId: PaneId): string {
  return `${STORAGE_KEY_PREFIX}${paneId}`;
}

export function clampColumnWidth(column: ColumnKey, value: number): number {
  const { defaultWidth, minWidth, maxWidth } = COLUMN_WIDTH_CONSTRAINTS[column];
  if (!Number.isFinite(value)) {
    return defaultWidth;
  }
  return Math.min(maxWidth, Math.max(minWidth, Math.round(value)));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** localStorage からペイン単位の列幅を安全に読み込む（不正値は既定値へフォールバック） */
function loadColumnWidths(paneId: PaneId): ColumnWidths {
  try {
    const raw = window.localStorage.getItem(getStorageKey(paneId));
    if (raw === null) {
      return { ...DEFAULT_COLUMN_WIDTHS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return { ...DEFAULT_COLUMN_WIDTHS };
    }

    const nextWidths: ColumnWidths = { ...DEFAULT_COLUMN_WIDTHS };
    for (const key of COLUMN_KEYS) {
      const rawValue = parsed[key];
      if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
        nextWidths[key] = clampColumnWidth(key, rawValue);
      }
    }
    return nextWidths;
  } catch {
    return { ...DEFAULT_COLUMN_WIDTHS };
  }
}

/** localStorage へペイン単位の列幅を安全に保存する */
function saveColumnWidths(paneId: PaneId, widths: ColumnWidths): void {
  try {
    window.localStorage.setItem(getStorageKey(paneId), JSON.stringify(widths));
  } catch {
    // ストレージ制限や無効環境でもアプリを継続させる
  }
}

/** テーブル列幅のドラッグ調整・オートフィット適用・リセット・永続化を管理するフック */
export function useColumnWidths({
  paneId,
  disabled,
  onResizeStateChange,
}: UseColumnWidthsOptions) {
  const [widths, setWidths] = useState<ColumnWidths>(() =>
    loadColumnWidths(paneId),
  );
  const [resizingColumn, setResizingColumn] = useState<ColumnKey | null>(null);

  const widthsRef = useRef<ColumnWidths>(widths);
  widthsRef.current = widths;
  const activeResizeRef = useRef<ActiveColumnResize | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const onResizeStateChangeRef = useRef(onResizeStateChange);
  onResizeStateChangeRef.current = onResizeStateChange;

  useEffect(() => {
    setWidths(loadColumnWidths(paneId));
  }, [paneId]);

  const isResizing = resizingColumn !== null;

  useEffect(() => {
    onResizeStateChangeRef.current?.(isResizing);
  }, [isResizing]);

  useEffect(() => {
    return () => {
      onResizeStateChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (disabled && activeResizeRef.current !== null) {
      activeResizeRef.current = null;
      setResizingColumn(null);
    }
  }, [disabled]);

  const suppressNextClick = useCallback(() => {
    let handled = false;
    const handleClickCapture = (event: MouseEvent) => {
      if (handled) {
        return;
      }
      handled = true;
      event.preventDefault();
      event.stopPropagation();
      window.removeEventListener("click", handleClickCapture, true);
    };

    window.addEventListener("click", handleClickCapture, true);
    window.setTimeout(() => {
      if (!handled) {
        handled = true;
        window.removeEventListener("click", handleClickCapture, true);
      }
    }, 0);
  }, []);

  const handleResizePointerDown = useCallback(
    (column: ColumnKey, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (disabledRef.current) {
        return;
      }

      activeResizeRef.current = {
        column,
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: widthsRef.current[column],
        hasMoved: false,
      };
      setResizingColumn(column);
    },
    [],
  );

  useEffect(() => {
    if (resizingColumn === null) {
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const active = activeResizeRef.current;
      if (active === null || event.pointerId !== active.pointerId) {
        return;
      }

      const deltaX = event.clientX - active.startX;
      if (deltaX !== 0) {
        active.hasMoved = true;
      }
      const nextWidth = clampColumnWidth(
        active.column,
        active.startWidth + deltaX,
      );
      if (nextWidth === widthsRef.current[active.column]) {
        return;
      }
      const nextWidths: ColumnWidths = {
        ...widthsRef.current,
        [active.column]: nextWidth,
      };
      widthsRef.current = nextWidths;
      setWidths(nextWidths);
    };

    const finishResize = (pointerId?: number) => {
      const active = activeResizeRef.current;
      if (active === null) {
        return;
      }
      if (pointerId !== undefined && pointerId !== active.pointerId) {
        return;
      }

      const moved = active.hasMoved;
      activeResizeRef.current = null;
      setResizingColumn(null);

      if (moved) {
        saveColumnWidths(paneId, widthsRef.current);
        suppressNextClick();
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      finishResize(event.pointerId);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      finishResize(event.pointerId);
    };

    const handleWindowBlur = () => {
      finishResize();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [resizingColumn, paneId, suppressNextClick]);

  const setColumnWidth = useCallback(
    (column: ColumnKey, width: number) => {
      const clamped = clampColumnWidth(column, width);
      const nextWidths: ColumnWidths = {
        ...widthsRef.current,
        [column]: clamped,
      };
      widthsRef.current = nextWidths;
      setWidths(nextWidths);
      saveColumnWidths(paneId, nextWidths);
    },
    [paneId],
  );

  const setAllColumnWidths = useCallback(
    (widthsInput: ColumnWidths) => {
      const nextWidths: ColumnWidths = {
        name: clampColumnWidth("name", widthsInput.name),
        modified: clampColumnWidth("modified", widthsInput.modified),
        kind: clampColumnWidth("kind", widthsInput.kind),
        size: clampColumnWidth("size", widthsInput.size),
      };
      widthsRef.current = nextWidths;
      setWidths(nextWidths);
      saveColumnWidths(paneId, nextWidths);
    },
    [paneId],
  );

  const resetColumnWidth = useCallback(
    (column: ColumnKey) => {
      const defaultWidth = COLUMN_WIDTH_CONSTRAINTS[column].defaultWidth;
      const nextWidths: ColumnWidths = {
        ...widthsRef.current,
        [column]: defaultWidth,
      };
      widthsRef.current = nextWidths;
      setWidths(nextWidths);
      saveColumnWidths(paneId, nextWidths);
    },
    [paneId],
  );

  const resetAllColumnWidths = useCallback(() => {
    const nextWidths: ColumnWidths = { ...DEFAULT_COLUMN_WIDTHS };
    widthsRef.current = nextWidths;
    setWidths(nextWidths);
    saveColumnWidths(paneId, nextWidths);
  }, [paneId]);

  const totalWidth = useMemo(
    () =>
      widths.name + widths.modified + widths.kind + widths.size,
    [widths],
  );

  return {
    widths,
    totalWidth,
    resizingColumn,
    isResizing,
    handleResizePointerDown,
    setColumnWidth,
    setAllColumnWidths,
    resetColumnWidth,
    resetAllColumnWidths,
  };
}

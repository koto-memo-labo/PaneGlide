import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const STORAGE_KEY = "paneglide:sidebar-width:v1";

/** 左サイドバーの初期幅・最小幅・静的最大幅（px） */
export const DEFAULT_SIDEBAR_WIDTH = 220;
export const MIN_SIDEBAR_WIDTH = 160;
export const MAX_SIDEBAR_WIDTH = 480;

/** 1画面／2画面時にメインペイン側へ最低限確保する幅（px） */
const MIN_WORKSPACE_WIDTH_SINGLE = 320;
const MIN_WORKSPACE_WIDTH_DUAL = 480;

interface ActiveSidebarResize {
  pointerId: number;
  startX: number;
  startWidth: number;
  hasMoved: boolean;
}

interface UseSidebarWidthOptions {
  isDualPane: boolean;
  disabled: boolean;
  onBeforeStart?: () => void;
  onResizeStateChange?: (isResizing: boolean) => void;
}

/** 永続化対象のサイドバー幅を安全な範囲へクランプする（非有限数は初期幅へフォールバック） */
export function clampStoredSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.min(
    MAX_SIDEBAR_WIDTH,
    Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)),
  );
}

/** 現在のウィンドウ幅と画面分割状態に応じた左サイドバーの動的最大幅（px）を算出する */
export function computeDynamicMaxSidebarWidth(
  viewportWidth: number,
  isDualPane: boolean,
): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return MAX_SIDEBAR_WIDTH;
  }
  const minWorkspaceWidth = isDualPane
    ? MIN_WORKSPACE_WIDTH_DUAL
    : MIN_WORKSPACE_WIDTH_SINGLE;
  return Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth - minWorkspaceWidth)),
  );
}

/** 現在のビューポート幅を取得する */
function readViewportWidth(): number {
  if (typeof window === "undefined") {
    return MAX_SIDEBAR_WIDTH + MIN_WORKSPACE_WIDTH_DUAL;
  }
  return window.innerWidth;
}

/** localStorage から左サイドバー幅を安全に読み込む（不正値・非有限数は初期幅へフォールバック） */
function loadSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "number" || !Number.isFinite(parsed)) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    return clampStoredSidebarWidth(parsed);
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

/** localStorage へ左サイドバー幅を安全に保存する */
function saveSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(clampStoredSidebarWidth(width)),
    );
  } catch {
    // ストレージ制限や無効環境でもアプリを継続させる
  }
}

/** 左サイドバーの横幅ドラッグ調整・動的最大幅クランプ・初期幅リセット・永続化を管理するフック */
export function useSidebarWidth({
  isDualPane,
  disabled,
  onBeforeStart,
  onResizeStateChange,
}: UseSidebarWidthOptions) {
  const [preferredWidth, setPreferredWidth] = useState<number>(() =>
    loadSidebarWidth(),
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readViewportWidth(),
  );
  const [isResizing, setIsResizing] = useState(false);

  const maxWidth = computeDynamicMaxSidebarWidth(viewportWidth, isDualPane);
  const width = Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH, preferredWidth));

  const preferredWidthRef = useRef<number>(preferredWidth);
  preferredWidthRef.current = preferredWidth;
  const effectiveWidthRef = useRef<number>(width);
  effectiveWidthRef.current = width;
  const maxWidthRef = useRef<number>(maxWidth);
  maxWidthRef.current = maxWidth;
  const activeResizeRef = useRef<ActiveSidebarResize | null>(null);
  const disabledRef = useRef<boolean>(disabled);
  disabledRef.current = disabled;
  const onBeforeStartRef = useRef(onBeforeStart);
  onBeforeStartRef.current = onBeforeStart;
  const onResizeStateChangeRef = useRef(onResizeStateChange);
  onResizeStateChangeRef.current = onResizeStateChange;

  useEffect(() => {
    const handleWindowResize = () => {
      setViewportWidth(readViewportWidth());
    };
    window.addEventListener("resize", handleWindowResize);
    return () => {
      window.removeEventListener("resize", handleWindowResize);
    };
  }, []);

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
      setIsResizing(false);
    }
  }, [disabled]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (disabledRef.current) {
        return;
      }

      onBeforeStartRef.current?.();
      activeResizeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: effectiveWidthRef.current,
        hasMoved: false,
      };
      setIsResizing(true);
    },
    [],
  );

  useEffect(() => {
    if (!isResizing) {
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
      const nextWidth = Math.min(
        maxWidthRef.current,
        Math.max(MIN_SIDEBAR_WIDTH, Math.round(active.startWidth + deltaX)),
      );
      if (nextWidth === preferredWidthRef.current) {
        return;
      }
      preferredWidthRef.current = nextWidth;
      setPreferredWidth(nextWidth);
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
      setIsResizing(false);

      if (moved) {
        saveSidebarWidth(preferredWidthRef.current);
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
  }, [isResizing]);

  const resetSidebarWidth = useCallback(() => {
    if (disabledRef.current) {
      return;
    }
    preferredWidthRef.current = DEFAULT_SIDEBAR_WIDTH;
    setPreferredWidth(DEFAULT_SIDEBAR_WIDTH);
    saveSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  }, []);

  return {
    width,
    minWidth: MIN_SIDEBAR_WIDTH,
    maxWidth,
    isResizing,
    handleResizePointerDown,
    resetSidebarWidth,
  };
}

import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  MarqueeRect,
  PaneController,
  PaneId,
  SelectionSnapshot,
} from "../types/pane";

const MARQUEE_THRESHOLD_PX = 6;
const HOVER_RELEASE_MOVE_PX = 2;
const AUTO_SCROLL_EDGE_PX = 32;
const AUTO_SCROLL_MIN_SPEED_PX = 4;
const AUTO_SCROLL_MAX_SPEED_PX = 24;
const FRAME_BASE_MS = 16.67;

type MarqueeSelectionMode = "replace" | "toggle" | "add";

/** 描画対象の矩形選択状態 */
export interface ActiveMarqueeVisual {
  paneId: PaneId;
  rect: MarqueeRect;
}

interface PendingMarquee {
  pointerId: number;
  paneId: PaneId;
  container: HTMLElement;
  mode: MarqueeSelectionMode;
  startClientX: number;
  startClientY: number;
  startContentX: number;
  startContentY: number;
  initialSnapshot: SelectionSnapshot;
}

interface ActiveMarqueeSession {
  pointerId: number;
  paneId: PaneId;
  container: HTMLElement;
  mode: MarqueeSelectionMode;
  startContentX: number;
  startContentY: number;
  lastClientX: number;
  lastClientY: number;
  initialSnapshot: SelectionSnapshot;
  initialSelectedSet: Set<string>;
}

interface UseMarqueeSelectionOptions {
  disabled: boolean;
  getPane: (paneId: PaneId) => PaneController;
  onActivatePane: (paneId: PaneId) => void;
  onMarqueeStart?: () => void;
  onMarqueeStateChange?: (active: boolean) => void;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/** イベントターゲットから最も近い Element を解決する（Text ノード対策を含む） */
function resolveTargetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) {
    return target;
  }
  if (target instanceof Node) {
    return target.parentElement;
  }
  return null;
}

/** イベントターゲットが属するファイル行のパスを取得する */
function findRowEntryPath(target: EventTarget | null): string | null {
  const element = resolveTargetElement(target);
  const entryPath = element?.closest<HTMLTableRowElement>(
    "tr.file-row[data-entry-path]",
  )?.dataset.entryPath;
  return entryPath !== undefined && entryPath.length > 0 ? entryPath : null;
}

/** 矩形選択を開始すべきでない領域（D&D ハンドル・ヘッダー・リサイズハンドル等）か判定する */
function isExcludedStartTarget(target: EventTarget | null): boolean {
  const element = resolveTargetElement(target);
  if (element === null) {
    return true;
  }
  return (
    element.closest(
      "[data-drag-handle='true'], thead, .column-resize-handle, input, textarea, select, button, [contenteditable='true']",
    ) !== null
  );
}

/** ポインター座標がコンテナのスクロールバー内側（クライアント領域内）にあるか判定する */
function isPointInsideContainerClientArea(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  const rect = container.getBoundingClientRect();
  const offsetX = clientX - rect.left - container.clientLeft;
  const offsetY = clientY - rect.top - container.clientTop;
  return (
    offsetX >= 0 &&
    offsetX < container.clientWidth &&
    offsetY >= 0 &&
    offsetY < container.clientHeight
  );
}

/** 固定テーブルヘッダー（thead）の高さを取得する */
function getHeaderHeight(container: HTMLElement): number {
  const thead = container.querySelector("thead");
  return thead !== null ? Math.ceil(thead.getBoundingClientRect().height) : 0;
}

/** スクロールコンテナ内の可視表示領域（コンテンツ座標系）の境界を算出する */
function getVisibleContentBounds(container: HTMLElement): {
  visibleMinX: number;
  visibleMaxX: number;
  visibleMinY: number;
  visibleMaxY: number;
} {
  const maxX = Math.max(container.scrollWidth, container.clientWidth);
  const maxY = Math.max(container.scrollHeight, container.clientHeight);
  const headerHeight = getHeaderHeight(container);
  const visibleMinX = Math.ceil(Math.max(0, container.scrollLeft));
  const visibleMaxX = Math.floor(
    Math.min(maxX, container.scrollLeft + container.clientWidth),
  );
  const visibleMinY = Math.ceil(
    Math.max(headerHeight, container.scrollTop + headerHeight),
  );
  const visibleMaxY = Math.floor(
    Math.min(maxY, container.scrollTop + container.clientHeight),
  );
  return {
    visibleMinX,
    visibleMaxX,
    visibleMinY,
    visibleMaxY,
  };
}

/** クライアント座標をスクロールコンテナ内の可視コンテンツ座標へ厳密クランプして変換する */
function clientToContentPoint(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = container.getBoundingClientRect();
  const rawX = clientX - rect.left - container.clientLeft + container.scrollLeft;
  const rawY = clientY - rect.top - container.clientTop + container.scrollTop;
  const { visibleMinX, visibleMaxX, visibleMinY, visibleMaxY } =
    getVisibleContentBounds(container);
  return {
    x: clamp(rawX, visibleMinX, visibleMaxX),
    y: clamp(rawY, visibleMinY, visibleMaxY),
  };
}

/** 端からの距離・はみ出し量に応じた縦方向オートスクロール量を算出する */
function computeAutoScrollDeltaY(
  container: HTMLElement,
  clientY: number,
  dtMs: number,
): number {
  const rect = container.getBoundingClientRect();
  const headerBottom = rect.top + container.clientTop + getHeaderHeight(container);
  const viewportBottom = rect.top + container.clientTop + container.clientHeight;
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const scale = Math.min(Math.max(dtMs, 1) / FRAME_BASE_MS, 3);

  const topTriggerY = headerBottom + AUTO_SCROLL_EDGE_PX;
  if (clientY < topTriggerY && container.scrollTop > 0) {
    const ratio = clamp((topTriggerY - clientY) / AUTO_SCROLL_EDGE_PX, 0, 1.5);
    const speed =
      AUTO_SCROLL_MIN_SPEED_PX +
      (AUTO_SCROLL_MAX_SPEED_PX - AUTO_SCROLL_MIN_SPEED_PX) *
        Math.min(ratio, 1);
    const overflowBoost = ratio > 1 ? 1 + (ratio - 1) * 0.8 : 1;
    return -speed * overflowBoost * scale;
  }

  const bottomTriggerY = viewportBottom - AUTO_SCROLL_EDGE_PX;
  if (clientY > bottomTriggerY && container.scrollTop < maxScrollTop) {
    const ratio = clamp(
      (clientY - bottomTriggerY) / AUTO_SCROLL_EDGE_PX,
      0,
      1.5,
    );
    const speed =
      AUTO_SCROLL_MIN_SPEED_PX +
      (AUTO_SCROLL_MAX_SPEED_PX - AUTO_SCROLL_MIN_SPEED_PX) *
        Math.min(ratio, 1);
    const overflowBoost = ratio > 1 ? 1 + (ratio - 1) * 0.8 : 1;
    return speed * overflowBoost * scale;
  }

  return 0;
}

/** ファイル一覧の矩形範囲選択（ラバーバンド選択）を管理するフック */
export function useMarqueeSelection({
  disabled,
  getPane,
  onActivatePane,
  onMarqueeStart,
  onMarqueeStateChange,
}: UseMarqueeSelectionOptions) {
  const [marqueeVisual, setMarqueeVisual] =
    useState<ActiveMarqueeVisual | null>(null);
  const [isTracking, setIsTracking] = useState(false);
  const [isHoverSuppressed, setIsHoverSuppressed] = useState(false);

  const pendingRef = useRef<PendingMarquee | null>(null);
  const activeSessionRef = useRef<ActiveMarqueeSession | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const cleanupPendingClickSuppressRef = useRef<(() => void) | null>(null);
  const hoverSuppressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const activeReportedRef = useRef(false);

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const getPaneRef = useRef(getPane);
  getPaneRef.current = getPane;
  const onActivatePaneRef = useRef(onActivatePane);
  onActivatePaneRef.current = onActivatePane;
  const onMarqueeStartRef = useRef(onMarqueeStart);
  onMarqueeStartRef.current = onMarqueeStart;
  const onMarqueeStateChangeRef = useRef(onMarqueeStateChange);
  onMarqueeStateChangeRef.current = onMarqueeStateChange;

  const notifyActiveState = useCallback((active: boolean) => {
    if (activeReportedRef.current !== active) {
      activeReportedRef.current = active;
      onMarqueeStateChangeRef.current?.(active);
    }
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTimeRef.current = null;
  }, []);

  const clearPendingClickSuppression = useCallback(() => {
    if (cleanupPendingClickSuppressRef.current !== null) {
      cleanupPendingClickSuppressRef.current();
      cleanupPendingClickSuppressRef.current = null;
    }
  }, []);

  const suppressNextClick = useCallback(() => {
    clearPendingClickSuppression();

    let cleaned = false;
    let timerId = 0;

    const cleanup = () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      window.clearTimeout(timerId);
      window.removeEventListener("click", handleClickCapture, true);
      if (cleanupPendingClickSuppressRef.current === cleanup) {
        cleanupPendingClickSuppressRef.current = null;
      }
    };

    const handleClickCapture = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    };

    window.addEventListener("click", handleClickCapture, true);
    // ポインターを要素外やウィンドウ外で離して click が発火しなかった場合でも次タスクで確実に解除する
    timerId = window.setTimeout(cleanup, 0);
    cleanupPendingClickSuppressRef.current = cleanup;
  }, [clearPendingClickSuppression]);

  const armClickSuppressionUntilPointerUp = useCallback(
    (pointerId: number) => {
      clearPendingClickSuppression();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        window.removeEventListener("pointerup", handlePointerUpCapture, true);
        window.removeEventListener(
          "pointercancel",
          handleCancelOrBlurCapture,
          true,
        );
        window.removeEventListener("blur", handleCancelOrBlurCapture);
        window.removeEventListener(
          "pointerdown",
          handleCancelOrBlurCapture,
          true,
        );
        if (cleanupPendingClickSuppressRef.current === cleanup) {
          cleanupPendingClickSuppressRef.current = null;
        }
      };

      const handlePointerUpCapture = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) {
          return;
        }
        cleanup();
        suppressNextClick();
      };

      const handleCancelOrBlurCapture = () => {
        cleanup();
      };

      window.addEventListener("pointerup", handlePointerUpCapture, true);
      window.addEventListener("pointercancel", handleCancelOrBlurCapture, true);
      window.addEventListener("blur", handleCancelOrBlurCapture);
      window.addEventListener("pointerdown", handleCancelOrBlurCapture, true);
      cleanupPendingClickSuppressRef.current = cleanup;
    },
    [clearPendingClickSuppression, suppressNextClick],
  );

  const updateMarqueeFromPointer = useCallback(
    (session: ActiveMarqueeSession) => {
      const { container } = session;
      const currentPoint = clientToContentPoint(
        container,
        session.lastClientX,
        session.lastClientY,
      );

      const selectLeft = Math.min(session.startContentX, currentPoint.x);
      const selectRight = Math.max(session.startContentX, currentPoint.x);
      const selectTop = Math.min(session.startContentY, currentPoint.y);
      const selectBottom = Math.max(session.startContentY, currentPoint.y);
      const effectiveRight = Math.max(selectRight, selectLeft + 1);
      const effectiveBottom = Math.max(selectBottom, selectTop + 1);

      const { visibleMinX, visibleMaxX, visibleMinY, visibleMaxY } =
        getVisibleContentBounds(container);

      const drawLeft = clamp(selectLeft, visibleMinX, visibleMaxX);
      const drawRight = clamp(selectRight, visibleMinX, visibleMaxX);
      const drawTop = clamp(selectTop, visibleMinY, visibleMaxY);
      const drawBottom = clamp(selectBottom, visibleMinY, visibleMaxY);

      setMarqueeVisual({
        paneId: session.paneId,
        rect: {
          left: drawLeft,
          top: drawTop,
          width: Math.max(0, drawRight - drawLeft),
          height: Math.max(0, drawBottom - drawTop),
        },
      });

      const containerRect = container.getBoundingClientRect();
      const rows = container.querySelectorAll<HTMLTableRowElement>(
        "tbody tr.file-row[data-entry-path]",
      );
      const intersectedSet = new Set<string>();
      const intersectedPaths: string[] = [];

      for (const row of rows) {
        const entryPath = row.dataset.entryPath;
        if (!entryPath) {
          continue;
        }
        const rowRect = row.getBoundingClientRect();
        const rowLeft =
          rowRect.left -
          containerRect.left -
          container.clientLeft +
          container.scrollLeft;
        const rowRight = rowLeft + rowRect.width;
        const rowTop =
          rowRect.top -
          containerRect.top -
          container.clientTop +
          container.scrollTop;
        const rowBottom = rowTop + rowRect.height;

        if (
          selectLeft < rowRight &&
          effectiveRight > rowLeft &&
          selectTop < rowBottom &&
          effectiveBottom > rowTop
        ) {
          intersectedSet.add(entryPath);
          intersectedPaths.push(entryPath);
        }
      }

      const pane = getPaneRef.current(session.paneId);
      const visiblePaths = pane.visibleEntries.map((entry) => entry.path);

      let nextPaths: string[];
      if (session.mode === "replace") {
        nextPaths = visiblePaths.filter((path) => intersectedSet.has(path));
      } else if (session.mode === "add") {
        nextPaths = visiblePaths.filter(
          (path) =>
            session.initialSelectedSet.has(path) || intersectedSet.has(path),
        );
      } else {
        nextPaths = visiblePaths.filter(
          (path) =>
            session.initialSelectedSet.has(path) !== intersectedSet.has(path),
        );
      }

      const nextPathSet = new Set(nextPaths);
      let nextAnchor: string | null = null;
      let nextFocus: string | null = null;

      if (nextPaths.length > 0) {
        const isDraggingDown = currentPoint.y >= session.startContentY;
        const activeIntersected = intersectedPaths.filter((path) =>
          nextPathSet.has(path),
        );

        if (activeIntersected.length > 0) {
          const firstIntersected = activeIntersected[0];
          const lastIntersected =
            activeIntersected[activeIntersected.length - 1];
          const dragOriginPath = isDraggingDown
            ? firstIntersected
            : lastIntersected;
          const dragEdgePath = isDraggingDown
            ? lastIntersected
            : firstIntersected;

          if (session.mode === "replace") {
            nextAnchor = dragOriginPath;
            nextFocus = dragEdgePath;
          } else {
            const initialAnchor = session.initialSnapshot.anchorPath;
            nextAnchor =
              initialAnchor !== null && nextPathSet.has(initialAnchor)
                ? initialAnchor
                : dragOriginPath;
            nextFocus = dragEdgePath;
          }
        } else {
          const initialAnchor = session.initialSnapshot.anchorPath;
          const initialFocus = session.initialSnapshot.focusedPath;
          nextAnchor =
            initialAnchor !== null && nextPathSet.has(initialAnchor)
              ? initialAnchor
              : nextPaths[0];
          nextFocus =
            initialFocus !== null && nextPathSet.has(initialFocus)
              ? initialFocus
              : nextPaths[nextPaths.length - 1];
        }
      }

      pane.applyMarqueeSelection(nextPaths, nextFocus, nextAnchor);
    },
    [],
  );

  const syncAutoScrollLoop = useCallback(() => {
    const active = activeSessionRef.current;
    if (active === null) {
      stopAutoScroll();
      return;
    }

    const previewDelta = computeAutoScrollDeltaY(
      active.container,
      active.lastClientY,
      FRAME_BASE_MS,
    );
    if (previewDelta === 0) {
      stopAutoScroll();
      return;
    }

    if (rafIdRef.current !== null) {
      return;
    }

    const tick = (now: number) => {
      rafIdRef.current = null;
      const currentSession = activeSessionRef.current;
      if (currentSession === null || disabledRef.current) {
        lastFrameTimeRef.current = null;
        return;
      }

      const prevTime = lastFrameTimeRef.current ?? now - FRAME_BASE_MS;
      const dtMs = now - prevTime;
      lastFrameTimeRef.current = now;

      const deltaY = computeAutoScrollDeltaY(
        currentSession.container,
        currentSession.lastClientY,
        dtMs,
      );
      if (deltaY === 0) {
        lastFrameTimeRef.current = null;
        return;
      }

      const prevScrollTop = currentSession.container.scrollTop;
      currentSession.container.scrollTop = prevScrollTop + deltaY;
      if (currentSession.container.scrollTop !== prevScrollTop) {
        updateMarqueeFromPointer(currentSession);
      }

      const nextDelta = computeAutoScrollDeltaY(
        currentSession.container,
        currentSession.lastClientY,
        FRAME_BASE_MS,
      );
      if (nextDelta !== 0) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        lastFrameTimeRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [stopAutoScroll, updateMarqueeFromPointer]);

  const clearHoverSuppression = useCallback(() => {
    hoverSuppressOriginRef.current = null;
    setIsHoverSuppressed(false);
  }, []);

  const armHoverSuppression = useCallback((originX: number, originY: number) => {
    hoverSuppressOriginRef.current = { x: originX, y: originY };
    setIsHoverSuppressed(true);
  }, []);

  const stopMarquee = useCallback(
    ({
      restoreSnapshot,
      suppressHover = false,
    }: {
      restoreSnapshot: boolean;
      suppressHover?: boolean;
    }) => {
      stopAutoScroll();
      const active = activeSessionRef.current;
      pendingRef.current = null;
      activeSessionRef.current = null;
      setMarqueeVisual(null);
      setIsTracking(false);
      notifyActiveState(false);

      if (active !== null && suppressHover) {
        armHoverSuppression(active.lastClientX, active.lastClientY);
      } else if (!suppressHover) {
        clearHoverSuppression();
      }

      if (restoreSnapshot && active !== null) {
        getPaneRef.current(active.paneId).restoreSelectionSnapshot(
          active.initialSnapshot,
        );
      }
    },
    [stopAutoScroll, notifyActiveState, armHoverSuppression, clearHoverSuppression],
  );

  const cancelMarqueeSelection = useCallback(() => {
    stopMarquee({ restoreSnapshot: false });
  }, [stopMarquee]);

  const cancelMarqueeIfOtherPane = useCallback(
    (targetPaneId: PaneId) => {
      const currentPaneId =
        activeSessionRef.current?.paneId ?? pendingRef.current?.paneId ?? null;
      if (currentPaneId !== null && currentPaneId !== targetPaneId) {
        cancelMarqueeSelection();
      }
    },
    [cancelMarqueeSelection],
  );

  useEffect(() => {
    if (disabled) {
      cancelMarqueeSelection();
    }
  }, [disabled, cancelMarqueeSelection]);

  useEffect(() => {
    const handleSelectStart = (event: Event) => {
      if (pendingRef.current !== null || activeSessionRef.current !== null) {
        event.preventDefault();
      }
    };

    window.addEventListener("selectstart", handleSelectStart, true);
    return () => {
      window.removeEventListener("selectstart", handleSelectStart, true);
    };
  }, []);

  useEffect(() => {
    return () => {
      stopAutoScroll();
      clearPendingClickSuppression();
    };
  }, [stopAutoScroll, clearPendingClickSuppression]);

  const handleListPointerDown = useCallback(
    (paneId: PaneId, event: ReactPointerEvent<HTMLElement>) => {
      if (
        disabledRef.current ||
        event.button !== 0 ||
        event.ctrlKey ||
        activeSessionRef.current !== null
      ) {
        return;
      }

      const container = event.currentTarget;
      if (
        !isPointInsideContainerClientArea(
          container,
          event.clientX,
          event.clientY,
        ) ||
        isExcludedStartTarget(event.target)
      ) {
        return;
      }

      const pane = getPaneRef.current(paneId);
      if (!event.metaKey && !event.shiftKey) {
        const rowEntryPath = findRowEntryPath(event.target);
        if (
          rowEntryPath !== null &&
          pane.renamingPath !== rowEntryPath &&
          pane.selectedPathSet.has(rowEntryPath)
        ) {
          return;
        }
      }

      const mode: MarqueeSelectionMode = event.metaKey
        ? "toggle"
        : event.shiftKey
          ? "add"
          : "replace";
      const startContent = clientToContentPoint(
        container,
        event.clientX,
        event.clientY,
      );
      const initialSnapshot = pane.getSelectionSnapshot();

      pendingRef.current = {
        pointerId: event.pointerId,
        paneId,
        container,
        mode,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startContentX: startContent.x,
        startContentY: startContent.y,
        initialSnapshot,
      };
      setIsTracking(true);
    },
    [],
  );

  useEffect(() => {
    if (!isTracking) {
      return;
    }

    const trackedContainer =
      activeSessionRef.current?.container ??
      pendingRef.current?.container ??
      null;

    const handleContainerScroll = () => {
      const active = activeSessionRef.current;
      if (active === null || disabledRef.current) {
        return;
      }
      updateMarqueeFromPointer(active);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const active = activeSessionRef.current;
      if (active === null) {
        const pending = pendingRef.current;
        if (pending === null || event.pointerId !== pending.pointerId) {
          return;
        }
        if (disabledRef.current) {
          cancelMarqueeSelection();
          return;
        }

        const distance = Math.hypot(
          event.clientX - pending.startClientX,
          event.clientY - pending.startClientY,
        );
        if (distance < MARQUEE_THRESHOLD_PX) {
          return;
        }

        pendingRef.current = null;
        const session: ActiveMarqueeSession = {
          pointerId: pending.pointerId,
          paneId: pending.paneId,
          container: pending.container,
          mode: pending.mode,
          startContentX: pending.startContentX,
          startContentY: pending.startContentY,
          lastClientX: event.clientX,
          lastClientY: event.clientY,
          initialSnapshot: pending.initialSnapshot,
          initialSelectedSet: new Set(pending.initialSnapshot.selectedPaths),
        };
        activeSessionRef.current = session;
        clearHoverSuppression();
        window.getSelection()?.removeAllRanges();
        if (
          document.activeElement instanceof HTMLInputElement ||
          document.activeElement instanceof HTMLTextAreaElement
        ) {
          document.activeElement.blur();
        }
        notifyActiveState(true);
        onActivatePaneRef.current(pending.paneId);
        onMarqueeStartRef.current?.();
        event.preventDefault();
        updateMarqueeFromPointer(session);
        syncAutoScrollLoop();
        return;
      }

      if (event.pointerId !== active.pointerId) {
        return;
      }

      event.preventDefault();
      active.lastClientX = event.clientX;
      active.lastClientY = event.clientY;
      updateMarqueeFromPointer(active);
      syncAutoScrollLoop();
    };

    const handlePointerUp = (event: PointerEvent) => {
      const active = activeSessionRef.current;
      if (active === null) {
        const pending = pendingRef.current;
        if (pending === null || event.pointerId === pending.pointerId) {
          cancelMarqueeSelection();
        }
        return;
      }

      if (event.pointerId !== active.pointerId) {
        return;
      }

      active.lastClientX = event.clientX;
      active.lastClientY = event.clientY;
      updateMarqueeFromPointer(active);
      suppressNextClick();
      stopMarquee({ restoreSnapshot: false, suppressHover: true });
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const currentPointerId =
        activeSessionRef.current?.pointerId ?? pendingRef.current?.pointerId;
      if (
        currentPointerId !== undefined &&
        event.pointerId !== currentPointerId
      ) {
        return;
      }
      cancelMarqueeSelection();
    };

    const handleWindowBlur = () => {
      cancelMarqueeSelection();
    };

    const handleKeyDownCapture = (event: KeyboardEvent) => {
      const active = activeSessionRef.current;
      if (active === null) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const pointerId = active.pointerId;
        stopMarquee({ restoreSnapshot: true, suppressHover: true });
        armClickSuppressionUntilPointerUp(pointerId);
      }
    };

    trackedContainer?.addEventListener("scroll", handleContainerScroll, {
      passive: true,
    });
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("keydown", handleKeyDownCapture, true);

    return () => {
      trackedContainer?.removeEventListener("scroll", handleContainerScroll);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      stopAutoScroll();
    };
  }, [
    isTracking,
    cancelMarqueeSelection,
    stopMarquee,
    notifyActiveState,
    clearHoverSuppression,
    updateMarqueeFromPointer,
    syncAutoScrollLoop,
    suppressNextClick,
    armClickSuppressionUntilPointerUp,
    stopAutoScroll,
  ]);

  useEffect(() => {
    if (!isHoverSuppressed) {
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const origin = hoverSuppressOriginRef.current;
      if (origin === null) {
        clearHoverSuppression();
        return;
      }
      const distance = Math.hypot(
        event.clientX - origin.x,
        event.clientY - origin.y,
      );
      if (distance >= HOVER_RELEASE_MOVE_PX) {
        clearHoverSuppression();
      }
    };

    const handlePointerDown = () => {
      clearHoverSuppression();
    };

    const handleWindowBlur = () => {
      clearHoverSuppression();
    };

    window.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [isHoverSuppressed, clearHoverSuppression]);

  return {
    marqueeVisual,
    isMarqueeSelecting: marqueeVisual !== null,
    isHoverSuppressed,
    handleListPointerDown,
    cancelMarqueeSelection,
    cancelMarqueeIfOtherPane,
  };
}

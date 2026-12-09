import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ActiveDragState, DragItem, DropTarget } from "../types/dnd";
import { FileEntry, TransferMode, VolumeInfo } from "../types/file";
import { PaneController, PaneId } from "../types/pane";
import {
  findDropTargetAtPoint,
  isCrossVolumeTransfer,
  isSameParentDir,
} from "../utils/dnd";
import { isSameOrDescendantPath, normalizePath } from "../utils/path";

const DRAG_THRESHOLD_PX = 6;

interface PendingDrag {
  pointerId: number;
  sourcePaneId: PaneId;
  entry: FileEntry;
  startX: number;
  startY: number;
}

interface UseInternalDragDropOptions {
  disabled: boolean;
  volumes: VolumeInfo[];
  getPane: (paneId: PaneId) => PaneController;
  onDrop: (items: DragItem[], target: DropTarget, mode: TransferMode) => void;
  onDragOut?: (items: DragItem[]) => void;
  onDragPointerMove?: (clientX: number, clientY: number) => void;
  onDragPointerEnd?: () => void;
}

/** 座標がブラウザウィンドウの境界外へ出ているか判定する */
function isOutsideWindowBounds(clientX: number, clientY: number): boolean {
  return (
    clientX < 0 ||
    clientY < 0 ||
    clientX >= window.innerWidth ||
    clientY >= window.innerHeight
  );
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

/** 入力欄などドラッグを開始すべきでない要素か判定する */
function isInteractiveChildElement(target: EventTarget | null): boolean {
  const element = resolveTargetElement(target);
  return (
    element?.closest("input, textarea, select, [contenteditable='true']") !==
    null
  );
}

/** アイコン＋ファイル名テキストのドラッグ開始領域内か判定する */
function isDragHandleTarget(target: EventTarget | null): boolean {
  const element = resolveTargetElement(target);
  return element?.closest("[data-drag-handle='true']") !== null;
}

/** ドロップ先が現在のドラッグ内容と転送モードに対して有効か判定する */
function isValidDropTarget(
  items: DragItem[],
  target: DropTarget,
  mode: TransferMode,
): boolean {
  if (items.length === 0 || normalizePath(target.path).length === 0) {
    return false;
  }
  if (
    items.some((item) => item.isDir && isSameOrDescendantPath(item.path, target.path))
  ) {
    return false;
  }
  if (
    mode === "move" &&
    items.every((item) => isSameParentDir(item.path, target.path))
  ) {
    return false;
  }
  return true;
}

/** 座標・修飾キー・ボリューム構成から有効なドロップ先と最終転送モードを解決する */
function resolveDropResolution(
  items: DragItem[],
  clientX: number,
  clientY: number,
  baseMode: TransferMode,
  volumes: VolumeInfo[],
): { dropTarget: DropTarget | null; mode: TransferMode } {
  const candidate = findDropTargetAtPoint(clientX, clientY);
  if (candidate === null) {
    return { dropTarget: null, mode: baseMode };
  }

  const sourcePaths = items.map((item) => item.path);
  const crossVolume = isCrossVolumeTransfer(
    sourcePaths,
    candidate.path,
    volumes,
  );
  // 異なるボリューム間の D&D は修飾キーに関わらず常にコピー固定とする
  const effectiveMode: TransferMode = crossVolume ? "copy" : baseMode;

  if (!isValidDropTarget(items, candidate, effectiveMode)) {
    return { dropTarget: null, mode: baseMode };
  }

  return { dropTarget: candidate, mode: effectiveMode };
}

/** ポインターイベント方式のアプリ内ドラッグ＆ドロップを管理するフック */
export function useInternalDragDrop({
  disabled,
  volumes,
  getPane,
  onDrop,
  onDragOut,
  onDragPointerMove,
  onDragPointerEnd,
}: UseInternalDragDropOptions) {
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const [isTracking, setIsTracking] = useState(false);

  const pendingRef = useRef<PendingDrag | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const volumesRef = useRef(volumes);
  volumesRef.current = volumes;
  const getPaneRef = useRef(getPane);
  getPaneRef.current = getPane;
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onDragOutRef = useRef(onDragOut);
  onDragOutRef.current = onDragOut;
  const onDragPointerMoveRef = useRef(onDragPointerMove);
  onDragPointerMoveRef.current = onDragPointerMove;
  const onDragPointerEndRef = useRef(onDragPointerEnd);
  onDragPointerEndRef.current = onDragPointerEnd;

  const cancelDrag = useCallback(() => {
    pendingRef.current = null;
    dragStateRef.current = null;
    setDragState(null);
    setIsTracking(false);
    onDragPointerEndRef.current?.();
  }, []);

  useEffect(() => {
    if (disabled) {
      cancelDrag();
    }
  }, [disabled, cancelDrag]);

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

  const handleRowPointerDown = useCallback(
    (
      paneId: PaneId,
      event: ReactPointerEvent<HTMLTableRowElement>,
      entry: FileEntry,
    ) => {
      if (
        disabledRef.current ||
        event.button !== 0 ||
        event.ctrlKey ||
        dragStateRef.current !== null ||
        isInteractiveChildElement(event.target)
      ) {
        return;
      }

      const isHandle = isDragHandleTarget(event.target);
      if (!isHandle) {
        if (event.metaKey || event.shiftKey) {
          return;
        }
        const sourcePane = getPaneRef.current(paneId);
        if (
          sourcePane.renamingPath === entry.path ||
          !sourcePane.selectedPathSet.has(entry.path)
        ) {
          return;
        }
      }

      pendingRef.current = {
        pointerId: event.pointerId,
        sourcePaneId: paneId,
        entry,
        startX: event.clientX,
        startY: event.clientY,
      };
      setIsTracking(true);
    },
    [],
  );

  useEffect(() => {
    if (!isTracking) {
      return;
    }

    let dragOutTriggered = false;

    const triggerDragOut = () => {
      const active = dragStateRef.current;
      const onDragOutCallback = onDragOutRef.current;
      if (
        active === null ||
        dragOutTriggered ||
        onDragOutCallback === undefined
      ) {
        return;
      }
      dragOutTriggered = true;
      const items = active.items;
      // ネイティブドラッグへ切り替わる前にアプリ内 D&D のゴースト・ハイライト・リスナーを即座に解除する
      suppressNextClick();
      cancelDrag();
      onDragOutCallback(items);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const active = dragStateRef.current;
      if (active === null) {
        const pending = pendingRef.current;
        if (pending === null || event.pointerId !== pending.pointerId) {
          return;
        }
        if (disabledRef.current) {
          cancelDrag();
          return;
        }

        const distance = Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY,
        );
        if (distance < DRAG_THRESHOLD_PX) {
          return;
        }

        const sourcePane = getPaneRef.current(pending.sourcePaneId);
        let sourceEntries: FileEntry[];
        if (sourcePane.selectedPathSet.has(pending.entry.path)) {
          sourceEntries =
            sourcePane.selectedEntries.length > 0
              ? sourcePane.selectedEntries
              : [pending.entry];
        } else {
          sourcePane.selectSingle(pending.entry.path);
          sourceEntries = [pending.entry];
        }

        const items: DragItem[] = sourceEntries.map((item) => ({
          path: item.path,
          name: item.name,
          isDir: item.is_dir,
        }));
        const baseMode: TransferMode = event.altKey ? "copy" : "move";
        const { dropTarget, mode } = resolveDropResolution(
          items,
          event.clientX,
          event.clientY,
          baseMode,
          volumesRef.current,
        );

        pendingRef.current = null;
        const nextState: ActiveDragState = {
          sourcePaneId: pending.sourcePaneId,
          items,
          mode,
          clientX: event.clientX,
          clientY: event.clientY,
          dropTarget,
        };
        dragStateRef.current = nextState;
        if (
          (event.buttons & 1) !== 0 &&
          isOutsideWindowBounds(event.clientX, event.clientY)
        ) {
          event.preventDefault();
          triggerDragOut();
          return;
        }
        setDragState(nextState);
        onDragPointerMoveRef.current?.(event.clientX, event.clientY);
        event.preventDefault();
        return;
      }

      if (
        (event.buttons & 1) !== 0 &&
        isOutsideWindowBounds(event.clientX, event.clientY)
      ) {
        event.preventDefault();
        triggerDragOut();
        return;
      }

      event.preventDefault();
      const baseMode: TransferMode = event.altKey ? "copy" : "move";
      const { dropTarget, mode } = resolveDropResolution(
        active.items,
        event.clientX,
        event.clientY,
        baseMode,
        volumesRef.current,
      );
      const nextState: ActiveDragState = {
        ...active,
        mode,
        clientX: event.clientX,
        clientY: event.clientY,
        dropTarget,
      };
      dragStateRef.current = nextState;
      setDragState(nextState);
      onDragPointerMoveRef.current?.(event.clientX, event.clientY);
    };

    const handleDocumentLeave = (event: MouseEvent | PointerEvent) => {
      if (dragStateRef.current === null || (event.buttons & 1) === 0) {
        return;
      }
      triggerDragOut();
    };

    const handlePointerUp = (event: PointerEvent) => {
      const active = dragStateRef.current;
      if (active === null) {
        const pending = pendingRef.current;
        if (pending === null || event.pointerId === pending.pointerId) {
          cancelDrag();
        }
        return;
      }

      suppressNextClick();
      const baseMode: TransferMode = event.altKey ? "copy" : "move";
      const { dropTarget: finalTarget, mode: finalMode } = resolveDropResolution(
        active.items,
        event.clientX,
        event.clientY,
        baseMode,
        volumesRef.current,
      );
      const droppedItems = active.items;
      cancelDrag();

      if (finalTarget !== null) {
        onDropRef.current(droppedItems, finalTarget, finalMode);
      }
    };

    const handlePointerCancel = () => {
      cancelDrag();
    };

    const handleWindowBlur = () => {
      cancelDrag();
    };

    const updateModeForModifier = (altKey: boolean) => {
      const active = dragStateRef.current;
      if (active === null) {
        return;
      }
      const baseMode: TransferMode = altKey ? "copy" : "move";
      const { dropTarget, mode } = resolveDropResolution(
        active.items,
        active.clientX,
        active.clientY,
        baseMode,
        volumesRef.current,
      );
      if (mode === active.mode && dropTarget?.key === active.dropTarget?.key) {
        return;
      }
      const nextState: ActiveDragState = {
        ...active,
        mode,
        dropTarget,
      };
      dragStateRef.current = nextState;
      setDragState(nextState);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const active = dragStateRef.current;
      if (active === null) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelDrag();
        return;
      }
      if (event.key === "Alt" || event.altKey !== (active.mode === "copy")) {
        updateModeForModifier(event.altKey);
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const active = dragStateRef.current;
      if (active === null) {
        return;
      }
      if (event.key === "Alt" || event.altKey !== (active.mode === "copy")) {
        updateModeForModifier(event.altKey);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    document.documentElement.addEventListener(
      "pointerleave",
      handleDocumentLeave,
    );
    document.addEventListener("mouseleave", handleDocumentLeave);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      document.documentElement.removeEventListener(
        "pointerleave",
        handleDocumentLeave,
      );
      document.removeEventListener("mouseleave", handleDocumentLeave);
    };
  }, [isTracking, cancelDrag, suppressNextClick]);

  return {
    dragState,
    isDragging: dragState !== null,
    handleRowPointerDown,
    cancelDrag,
  };
}

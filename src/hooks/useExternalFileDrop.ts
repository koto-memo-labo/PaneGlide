import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { DropTarget, ExternalDropState } from "../types/dnd";
import { findDropTargetAtPoint, isValidExternalDropTarget } from "../utils/dnd";

interface UseExternalFileDropOptions {
  disabled: boolean;
  shouldIgnoreEvent?: (paths?: string[]) => boolean;
  onDragEnter?: () => void;
  onDrop: (paths: string[], target: DropTarget) => void;
  onActiveChange?: (isActive: boolean) => void;
  onDragPointerMove?: (clientX: number, clientY: number) => void;
  onDragPointerEnd?: () => void;
}

/** バックエンド取得前のフォールバック用 Y 座標オフセット（タイトルバー高さ相当）を返す */
function getFallbackDropYOffset(): number {
  if (typeof window === "undefined") {
    return 0;
  }
  const diff = window.outerHeight - window.innerHeight;
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

/** 外部ドラッグの座標から有効なドロップ先を解決する（wry の FullSizeContentView 由来 Y オフセットを補正） */
function resolveExternalDropTarget(
  paths: string[],
  position: { x: number; y: number },
  yOffset: number,
): DropTarget | null {
  if (paths.length === 0) {
    return null;
  }
  // macOS（WKWebView / wry）の onDragDropEvent は論理ピクセルを返すが、FullSizeContentView 有効時はタイトルバー分 Y 座標が下にオフセットされるため減算する
  const clientX = position.x;
  const clientY = position.y - yOffset;
  const candidate = findDropTargetAtPoint(clientX, clientY);
  if (candidate === null) {
    return null;
  }
  return isValidExternalDropTarget(paths, candidate) ? candidate : null;
}

/** Tauri v2 の外部ファイルドラッグ＆ドロップ（Finder 等）を受け入れるフック */
export function useExternalFileDrop({
  disabled,
  shouldIgnoreEvent,
  onDragEnter,
  onDrop,
  onActiveChange,
  onDragPointerMove,
  onDragPointerEnd,
}: UseExternalFileDropOptions) {
  const [externalDropState, setExternalDropState] =
    useState<ExternalDropState | null>(null);

  const activePathsRef = useRef<string[]>([]);
  const dropTargetKeyRef = useRef<string | null>(null);
  const lastPositionRef = useRef<{ x: number; y: number } | null>(null);
  const yOffsetRef = useRef<number | null>(null);
  const offsetSeqRef = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const shouldIgnoreEventRef = useRef(shouldIgnoreEvent);
  shouldIgnoreEventRef.current = shouldIgnoreEvent;
  const onDragEnterRef = useRef(onDragEnter);
  onDragEnterRef.current = onDragEnter;
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  const onDragPointerMoveRef = useRef(onDragPointerMove);
  onDragPointerMoveRef.current = onDragPointerMove;
  const onDragPointerEndRef = useRef(onDragPointerEnd);
  onDragPointerEndRef.current = onDragPointerEnd;

  const getCurrentDropYOffset = useCallback((): number => {
    return yOffsetRef.current ?? getFallbackDropYOffset();
  }, []);

  const refreshYOffset = useCallback(async () => {
    const seq = offsetSeqRef.current + 1;
    offsetSeqRef.current = seq;
    try {
      const nextOffset = await invoke<number>("get_drag_drop_y_offset");
      if (
        offsetSeqRef.current !== seq ||
        !Number.isFinite(nextOffset) ||
        nextOffset < 0
      ) {
        return;
      }

      const prevOffset = yOffsetRef.current;
      yOffsetRef.current = nextOffset;

      // enter 直後にオフセット値が変わった場合は現在ホバー中の座標でドロップ先を再評価する
      if (
        prevOffset !== nextOffset &&
        activePathsRef.current.length > 0 &&
        lastPositionRef.current !== null &&
        !disabledRef.current &&
        !(shouldIgnoreEventRef.current?.(activePathsRef.current) ?? false)
      ) {
        const nextTarget = resolveExternalDropTarget(
          activePathsRef.current,
          lastPositionRef.current,
          nextOffset,
        );
        const nextKey = nextTarget?.key ?? null;
        if (nextKey !== dropTargetKeyRef.current) {
          dropTargetKeyRef.current = nextKey;
          setExternalDropState({
            paths: activePathsRef.current,
            dropTarget: nextTarget,
          });
        }
        onDragPointerMoveRef.current?.(
          lastPositionRef.current.x,
          lastPositionRef.current.y - nextOffset,
        );
      }
    } catch {
      // 非 Tauri 環境や取得失敗時はウィンドウ寸法差フォールバックを使用する
    }
  }, []);

  const clearExternalDrag = useCallback(() => {
    activePathsRef.current = [];
    dropTargetKeyRef.current = null;
    lastPositionRef.current = null;
    setExternalDropState(null);
    onDragPointerEndRef.current?.();
    onActiveChangeRef.current?.(false);
  }, []);

  useEffect(() => {
    if (disabled) {
      clearExternalDrag();
    }
  }, [disabled, clearExternalDrag]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    const handleWindowBlur = () => {
      clearExternalDrag();
    };
    const handleWindowMetricsChange = () => {
      void refreshYOffset();
    };
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("resize", handleWindowMetricsChange);
    window.addEventListener("focus", handleWindowMetricsChange);

    void refreshYOffset();

    const subscribe = async () => {
      try {
        const fn = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) {
            return;
          }

          const payload = event.payload;

          if (payload.type === "enter") {
            const isBlocked =
              disabledRef.current ||
              (shouldIgnoreEventRef.current?.(payload.paths) ?? false);
            if (isBlocked || payload.paths.length === 0) {
              clearExternalDrag();
              return;
            }
            onDragEnterRef.current?.();
            activePathsRef.current = payload.paths;
            lastPositionRef.current = payload.position;
            const yOffset = getCurrentDropYOffset();
            const dropTarget = resolveExternalDropTarget(
              payload.paths,
              payload.position,
              yOffset,
            );
            dropTargetKeyRef.current = dropTarget?.key ?? null;
            setExternalDropState({
              paths: payload.paths,
              dropTarget,
            });
            onActiveChangeRef.current?.(true);
            onDragPointerMoveRef.current?.(
              payload.position.x,
              payload.position.y - yOffset,
            );
            void refreshYOffset();
            return;
          }

          if (payload.type === "over") {
            const currentPaths = activePathsRef.current;
            const isBlocked =
              disabledRef.current ||
              (shouldIgnoreEventRef.current?.(currentPaths) ?? false);
            if (isBlocked) {
              clearExternalDrag();
              return;
            }
            if (currentPaths.length === 0) {
              return;
            }
            lastPositionRef.current = payload.position;
            const yOffset = getCurrentDropYOffset();
            onDragPointerMoveRef.current?.(
              payload.position.x,
              payload.position.y - yOffset,
            );
            const dropTarget = resolveExternalDropTarget(
              currentPaths,
              payload.position,
              yOffset,
            );
            const nextKey = dropTarget?.key ?? null;
            if (nextKey === dropTargetKeyRef.current) {
              return;
            }
            dropTargetKeyRef.current = nextKey;
            setExternalDropState({
              paths: currentPaths,
              dropTarget,
            });
            return;
          }

          if (payload.type === "drop") {
            const droppedPaths =
              payload.paths.length > 0 ? payload.paths : activePathsRef.current;
            const isBlocked =
              disabledRef.current ||
              (shouldIgnoreEventRef.current?.(droppedPaths) ?? false);
            const finalTarget =
              !isBlocked && droppedPaths.length > 0
                ? resolveExternalDropTarget(
                    droppedPaths,
                    payload.position,
                    getCurrentDropYOffset(),
                  )
                : null;
            clearExternalDrag();

            if (!isBlocked && droppedPaths.length > 0 && finalTarget !== null) {
              onDragEnterRef.current?.();
              onDropRef.current(droppedPaths, finalTarget);
            }
            return;
          }

          if (payload.type === "leave") {
            clearExternalDrag();
          }
        });

        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
      } catch {
        // 非 Tauri 環境（ブラウザ単体確認等）ではイベント購読をスキップする
      }
    };

    void subscribe();

    return () => {
      disposed = true;
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("resize", handleWindowMetricsChange);
      window.removeEventListener("focus", handleWindowMetricsChange);
      if (unlisten !== null) {
        unlisten();
        unlisten = null;
      }
      onActiveChangeRef.current?.(false);
    };
  }, [clearExternalDrag, getCurrentDropYOffset, refreshYOffset]);

  return {
    externalDropState,
    isExternalDragging: externalDropState !== null,
    clearExternalDrag,
  };
}

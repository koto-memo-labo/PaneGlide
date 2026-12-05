import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { DragItem, ExternalDragEndedPayload } from "../types/dnd";
import { normalizePath } from "../utils/path";

const EXTERNAL_DRAG_ENDED_EVENT = "external-drag-ended";
const SELF_DROP_COOLDOWN_MS = 400;

interface UseExternalDragOutOptions {
  onBeforeStart?: () => void;
  onError: (message: string) => void;
}

/** 自己ドロップ比較用にパス区切り・末尾スラッシュ・Unicode 正規化を揃える */
function normalizePathForCompare(rawPath: string): string {
  return normalizePath(rawPath).normalize("NFC");
}

/** アプリ内から外部アプリ（Finder・Slack 等）への macOS ネイティブドラッグアウトを管理するフック */
export function useExternalDragOut({
  onBeforeStart,
  onError,
}: UseExternalDragOutOptions) {
  const [isDraggingOut, setIsDraggingOut] = useState(false);

  const isDraggingOutRef = useRef(false);
  const lastDragOutPathsRef = useRef<Set<string>>(new Set());
  const cooldownUntilRef = useRef(0);
  const sessionIdRef = useRef(0);
  const onBeforeStartRef = useRef(onBeforeStart);
  onBeforeStartRef.current = onBeforeStart;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const finishDragOut = useCallback(() => {
    if (!isDraggingOutRef.current) {
      return;
    }
    isDraggingOutRef.current = false;
    // OS 側のドロップ通知が終了通知より数ミリ秒遅れて届くレースを確実に弾く
    cooldownUntilRef.current = Date.now() + SELF_DROP_COOLDOWN_MS;
    setIsDraggingOut(false);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    const subscribe = async () => {
      try {
        const fn = await listen<ExternalDragEndedPayload>(
          EXTERNAL_DRAG_ENDED_EVENT,
          () => {
            if (!disposed) {
              finishDragOut();
            }
          },
        );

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
      if (unlisten !== null) {
        unlisten();
        unlisten = null;
      }
    };
  }, [finishDragOut]);

  useEffect(() => {
    if (!isDraggingOut) {
      return;
    }

    // 万一終了イベントを取りこぼした場合でも次のポインター操作時に確実に通常状態へ復帰させる
    const handleFallbackPointerDown = () => {
      finishDragOut();
    };

    window.addEventListener("pointerdown", handleFallbackPointerDown, true);
    window.addEventListener("mousedown", handleFallbackPointerDown, true);

    return () => {
      window.removeEventListener(
        "pointerdown",
        handleFallbackPointerDown,
        true,
      );
      window.removeEventListener("mousedown", handleFallbackPointerDown, true);
    };
  }, [isDraggingOut, finishDragOut]);

  const shouldBlockExternalDrop = useCallback((paths?: string[]): boolean => {
    if (isDraggingOutRef.current) {
      return true;
    }
    if (Date.now() < cooldownUntilRef.current) {
      if (paths === undefined || paths.length === 0) {
        return true;
      }
      const lastPaths = lastDragOutPathsRef.current;
      if (
        lastPaths.size > 0 &&
        paths.every((path) => lastPaths.has(normalizePathForCompare(path)))
      ) {
        return true;
      }
    }
    return false;
  }, []);

  const startExternalDragOut = useCallback(
    async (items: DragItem[]) => {
      if (items.length === 0 || isDraggingOutRef.current) {
        return;
      }

      const paths = items.map((item) => item.path);
      const currentSession = ++sessionIdRef.current;

      lastDragOutPathsRef.current = new Set(
        paths.map((path) => normalizePathForCompare(path)),
      );
      cooldownUntilRef.current = 0;

      // 自己ドロップを即時に防ぐため、ネイティブ呼び出し前に同期でドラッグアウト中フラグを立てる
      isDraggingOutRef.current = true;
      setIsDraggingOut(true);
      onBeforeStartRef.current?.();

      try {
        const started = await invoke<boolean>("start_external_drag", { paths });
        if (sessionIdRef.current === currentSession && !started) {
          finishDragOut();
        }
      } catch (err) {
        if (sessionIdRef.current === currentSession) {
          finishDragOut();
        }
        onErrorRef.current(String(err));
      }
    },
    [finishDragOut],
  );

  return {
    isDraggingOut,
    shouldBlockExternalDrop,
    startExternalDragOut,
  };
}

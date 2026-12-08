import { useCallback, useEffect, useRef } from "react";
import { PaneController, PaneId } from "../types/pane";
import {
  isImeComposingKeyEvent,
  isTypeAheadPrintableKey,
  isTypeAheadResetKey,
  resolveTypeAheadMatch,
  TYPE_AHEAD_RESET_MS,
} from "../utils/typeAhead";

interface UseTypeAheadSelectionOptions {
  disabled: boolean;
  getActivePaneId: () => PaneId;
  getPane: (paneId: PaneId) => PaneController;
  onMatchSelected?: (paneId: PaneId, matchedPath: string) => void;
}

/** メイン一覧での文字キー打鍵によるタイプアヘッド選択を管理するフック */
export function useTypeAheadSelection({
  disabled,
  getActivePaneId,
  getPane,
  onMatchSelected,
}: UseTypeAheadSelectionOptions) {
  const bufferRef = useRef<string>("");
  const timerRef = useRef<number | null>(null);

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const getActivePaneIdRef = useRef(getActivePaneId);
  getActivePaneIdRef.current = getActivePaneId;
  const getPaneRef = useRef(getPane);
  getPaneRef.current = getPane;
  const onMatchSelectedRef = useRef(onMatchSelected);
  onMatchSelectedRef.current = onMatchSelected;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetTypeAhead = useCallback(() => {
    clearTimer();
    bufferRef.current = "";
  }, [clearTimer]);

  useEffect(() => {
    if (disabled) {
      resetTypeAhead();
    }
  }, [disabled, resetTypeAhead]);

  useEffect(() => {
    const handleReset = () => {
      resetTypeAhead();
    };

    window.addEventListener("pointerdown", handleReset, true);
    window.addEventListener("mousedown", handleReset, true);
    window.addEventListener("click", handleReset, true);
    window.addEventListener("contextmenu", handleReset, true);
    window.addEventListener("auxclick", handleReset, true);
    window.addEventListener("blur", handleReset);

    return () => {
      window.removeEventListener("pointerdown", handleReset, true);
      window.removeEventListener("mousedown", handleReset, true);
      window.removeEventListener("click", handleReset, true);
      window.removeEventListener("contextmenu", handleReset, true);
      window.removeEventListener("auxclick", handleReset, true);
      window.removeEventListener("blur", handleReset);
      clearTimer();
    };
  }, [resetTypeAhead, clearTimer]);

  const handleTypeAheadKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      if (isImeComposingKeyEvent(event)) {
        return false;
      }

      if (isTypeAheadResetKey(event)) {
        resetTypeAhead();
        return false;
      }

      if (disabledRef.current || !isTypeAheadPrintableKey(event)) {
        return false;
      }

      const targetPaneId = getActivePaneIdRef.current();
      const targetPane = getPaneRef.current(targetPaneId);
      if (targetPane.visibleEntries.length === 0) {
        resetTypeAhead();
        return false;
      }

      const result = resolveTypeAheadMatch({
        entries: targetPane.visibleEntries,
        focusedPath: targetPane.focusedPath,
        previousBuffer: bufferRef.current,
        key: event.key,
      });

      bufferRef.current = result.nextBuffer;
      clearTimer();
      if (result.nextBuffer.length > 0) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          bufferRef.current = "";
        }, TYPE_AHEAD_RESET_MS);
      }

      if (result.matchedPath !== null) {
        targetPane.selectSingle(result.matchedPath);
        onMatchSelectedRef.current?.(targetPaneId, result.matchedPath);
      }

      return true;
    },
    [clearTimer, resetTypeAhead],
  );

  return {
    handleTypeAheadKeyDown,
    resetTypeAhead,
  };
}

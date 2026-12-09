import { useCallback, useEffect, useRef, useState } from "react";
import {
  SpringLoadDragSource,
  SpringLoadedTabTarget,
} from "../types/dnd";
import { PaneController, PaneId } from "../types/pane";
import { findSpringLoadedTabAtPoint } from "../utils/dnd";

const SPRING_LOAD_DELAY_MS = 450;

interface UseSpringLoadedTabOptions {
  active: boolean;
  disabled: boolean;
  isDualPane: boolean;
  getPane: (paneId: PaneId) => PaneController;
  onSwitchTab: (paneId: PaneId, tabId: string) => void;
}

/** ドラッグ中の非アクティブタブホバーによる自動切替（スプリングロードタブ）を管理するフック */
export function useSpringLoadedTab({
  active,
  disabled,
  isDualPane,
  getPane,
  onSwitchTab,
}: UseSpringLoadedTabOptions) {
  const [pendingTab, setPendingTab] = useState<SpringLoadedTabTarget | null>(
    null,
  );

  const pendingTabRef = useRef<SpringLoadedTabTarget | null>(null);
  const pendingSourceRef = useRef<SpringLoadDragSource | null>(null);
  const timerIdRef = useRef<number | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  const activeRef = useRef(active);
  activeRef.current = active;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const isDualPaneRef = useRef(isDualPane);
  isDualPaneRef.current = isDualPane;
  const getPaneRef = useRef(getPane);
  getPaneRef.current = getPane;
  const onSwitchTabRef = useRef(onSwitchTab);
  onSwitchTabRef.current = onSwitchTab;

  const clearPendingState = useCallback(() => {
    if (timerIdRef.current !== null) {
      window.clearTimeout(timerIdRef.current);
      timerIdRef.current = null;
    }
    pendingSourceRef.current = null;
    lastPointerRef.current = null;
    if (pendingTabRef.current !== null) {
      pendingTabRef.current = null;
      setPendingTab(null);
    }
  }, []);

  const cancelSpringLoad = useCallback(
    (source?: SpringLoadDragSource) => {
      // 他方の D&D 無効化遷移によって現在待機中のソースを誤って解除しないよう一致時のみキャンセルする
      if (source !== undefined && pendingSourceRef.current !== source) {
        return;
      }
      clearPendingState();
    },
    [clearPendingState],
  );

  const isCandidateSwitchable = useCallback(
    (candidate: SpringLoadedTabTarget): boolean => {
      if (candidate.paneId === "right" && !isDualPaneRef.current) {
        return false;
      }
      const pane = getPaneRef.current(candidate.paneId);
      if (pane.activeTabId === candidate.tabId) {
        return false;
      }
      return pane.tabs.some((tab) => tab.id === candidate.tabId);
    },
    [],
  );

  const updateSpringLoadPointer = useCallback(
    (source: SpringLoadDragSource, clientX: number, clientY: number) => {
      if (disabledRef.current) {
        clearPendingState();
        return;
      }

      const candidate = findSpringLoadedTabAtPoint(clientX, clientY);
      if (candidate === null || !isCandidateSwitchable(candidate)) {
        cancelSpringLoad(source);
        return;
      }

      lastPointerRef.current = { x: clientX, y: clientY };

      const currentPending = pendingTabRef.current;
      if (
        pendingSourceRef.current === source &&
        currentPending !== null &&
        currentPending.paneId === candidate.paneId &&
        currentPending.tabId === candidate.tabId
      ) {
        return;
      }

      if (timerIdRef.current !== null) {
        window.clearTimeout(timerIdRef.current);
        timerIdRef.current = null;
      }

      pendingSourceRef.current = source;
      pendingTabRef.current = candidate;
      setPendingTab(candidate);

      timerIdRef.current = window.setTimeout(() => {
        timerIdRef.current = null;
        const lastPointer = lastPointerRef.current;
        const stillValid =
          !disabledRef.current &&
          activeRef.current &&
          pendingSourceRef.current === source &&
          pendingTabRef.current?.paneId === candidate.paneId &&
          pendingTabRef.current?.tabId === candidate.tabId &&
          isCandidateSwitchable(candidate);

        let stillAtPoint = false;
        if (stillValid && lastPointer !== null) {
          const currentHit = findSpringLoadedTabAtPoint(
            lastPointer.x,
            lastPointer.y,
          );
          stillAtPoint =
            currentHit?.paneId === candidate.paneId &&
            currentHit?.tabId === candidate.tabId;
        }

        clearPendingState();

        if (stillValid && stillAtPoint) {
          onSwitchTabRef.current(candidate.paneId, candidate.tabId);
        }
      }, SPRING_LOAD_DELAY_MS);
    },
    [cancelSpringLoad, clearPendingState, isCandidateSwitchable],
  );

  useEffect(() => {
    if (!active || disabled) {
      clearPendingState();
    }
  }, [active, disabled, clearPendingState]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const handleWindowBlur = () => {
      clearPendingState();
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [active, clearPendingState]);

  useEffect(() => {
    return () => {
      clearPendingState();
    };
  }, [clearPendingState]);

  return {
    springLoadTab: pendingTab,
    updateSpringLoadPointer,
    cancelSpringLoad,
  };
}

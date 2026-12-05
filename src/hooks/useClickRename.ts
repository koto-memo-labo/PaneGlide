import {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { FileEntry } from "../types/file";
import { PaneController, PaneId } from "../types/pane";

const CLICK_RENAME_DELAY_MS = 350;
const WINDOW_FOCUS_GUARD_MS = 350;
const MAX_CLICK_MOVE_PX = 6;

interface ClickRenameCandidate {
  paneId: PaneId;
  entryPath: string;
  currentPath: string;
  startX: number;
  startY: number;
}

interface UseClickRenameOptions {
  disabled: boolean;
  activePaneId: PaneId;
  isDualPane: boolean;
  getPane: (paneId: PaneId) => PaneController;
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

/** イベントターゲットがファイル名テキスト領域内か判定する */
function isRenameTriggerTarget(target: EventTarget | null): boolean {
  const element = resolveTargetElement(target);
  return element?.closest("[data-rename-trigger='true']") !== null;
}

/** 単一選択済み項目のファイル名クリックによる遅延リネームを管理するフック */
export function useClickRename({
  disabled,
  activePaneId,
  isDualPane,
  getPane,
}: UseClickRenameOptions) {
  const timerRef = useRef<number | null>(null);
  const candidateRef = useRef<ClickRenameCandidate | null>(null);
  const lastWindowFocusAtRef = useRef<number>(0);

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const activePaneIdRef = useRef(activePaneId);
  activePaneIdRef.current = activePaneId;
  const isDualPaneRef = useRef(isDualPane);
  isDualPaneRef.current = isDualPane;
  const getPaneRef = useRef(getPane);
  getPaneRef.current = getPane;

  const isPaneCurrentlyActive = useCallback((paneId: PaneId): boolean => {
    return isDualPaneRef.current
      ? activePaneIdRef.current === paneId
      : paneId === "left";
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cancelClickRename = useCallback(() => {
    clearTimer();
    candidateRef.current = null;
  }, [clearTimer]);

  useEffect(() => {
    if (disabled) {
      cancelClickRename();
    }
  }, [disabled, cancelClickRename]);

  useEffect(() => {
    const handleWindowFocus = () => {
      lastWindowFocusAtRef.current = Date.now();
      cancelClickRename();
    };

    const handleGlobalPointerDown = () => {
      // 後続のバブルフェーズで行ごとの pointerdown 候補をセットできるよう、ここで既存状態を掃除する
      cancelClickRename();
    };

    const handleGlobalMouseDown = (event: MouseEvent) => {
      clearTimer();
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.detail >= 2 ||
        !isRenameTriggerTarget(event.target)
      ) {
        candidateRef.current = null;
      }
    };

    const handleGlobalCancel = () => {
      cancelClickRename();
    };

    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("pointerdown", handleGlobalPointerDown, true);
    window.addEventListener("mousedown", handleGlobalMouseDown, true);
    window.addEventListener("dblclick", handleGlobalCancel, true);
    window.addEventListener("contextmenu", handleGlobalCancel, true);
    window.addEventListener("auxclick", handleGlobalCancel, true);
    window.addEventListener("keydown", handleGlobalCancel, true);
    window.addEventListener("scroll", handleGlobalCancel, true);
    window.addEventListener("wheel", handleGlobalCancel, {
      capture: true,
      passive: true,
    });
    window.addEventListener("blur", handleGlobalCancel);
    window.addEventListener("resize", handleGlobalCancel);

    return () => {
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("pointerdown", handleGlobalPointerDown, true);
      window.removeEventListener("mousedown", handleGlobalMouseDown, true);
      window.removeEventListener("dblclick", handleGlobalCancel, true);
      window.removeEventListener("contextmenu", handleGlobalCancel, true);
      window.removeEventListener("auxclick", handleGlobalCancel, true);
      window.removeEventListener("keydown", handleGlobalCancel, true);
      window.removeEventListener("scroll", handleGlobalCancel, true);
      window.removeEventListener("wheel", handleGlobalCancel, true);
      window.removeEventListener("blur", handleGlobalCancel);
      window.removeEventListener("resize", handleGlobalCancel);
      clearTimer();
    };
  }, [cancelClickRename, clearTimer]);

  const handleRowPointerDown = useCallback(
    (
      paneId: PaneId,
      event: ReactPointerEvent<HTMLTableRowElement>,
      entry: FileEntry,
    ) => {
      if (
        disabledRef.current ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !isPaneCurrentlyActive(paneId) ||
        Date.now() - lastWindowFocusAtRef.current < WINDOW_FOCUS_GUARD_MS ||
        !isRenameTriggerTarget(event.target)
      ) {
        candidateRef.current = null;
        return;
      }

      const pane = getPaneRef.current(paneId);
      if (
        pane.renamingPath !== null ||
        pane.selectedEntries.length !== 1 ||
        pane.selectedEntries[0].path !== entry.path
      ) {
        candidateRef.current = null;
        return;
      }

      candidateRef.current = {
        paneId,
        entryPath: entry.path,
        currentPath: pane.currentPath,
        startX: event.clientX,
        startY: event.clientY,
      };
    },
    [isPaneCurrentlyActive],
  );

  const handleRowClick = useCallback(
    (
      paneId: PaneId,
      event: ReactMouseEvent<HTMLTableRowElement>,
      entry: FileEntry,
    ) => {
      const candidate = candidateRef.current;
      candidateRef.current = null;
      clearTimer();

      if (
        candidate === null ||
        disabledRef.current ||
        event.detail !== 1 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        candidate.paneId !== paneId ||
        candidate.entryPath !== entry.path ||
        !isPaneCurrentlyActive(paneId) ||
        Date.now() - lastWindowFocusAtRef.current < WINDOW_FOCUS_GUARD_MS ||
        !isRenameTriggerTarget(event.target)
      ) {
        return;
      }

      const moveDistance = Math.hypot(
        event.clientX - candidate.startX,
        event.clientY - candidate.startY,
      );
      if (moveDistance >= MAX_CLICK_MOVE_PX) {
        return;
      }

      const pane = getPaneRef.current(paneId);
      if (
        pane.currentPath !== candidate.currentPath ||
        pane.renamingPath !== null ||
        pane.selectedEntries.length !== 1 ||
        pane.selectedEntries[0].path !== entry.path
      ) {
        return;
      }

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;

        if (disabledRef.current) {
          return;
        }
        if (typeof document !== "undefined" && !document.hasFocus()) {
          return;
        }
        if (!isPaneCurrentlyActive(candidate.paneId)) {
          return;
        }

        const currentPane = getPaneRef.current(candidate.paneId);
        if (
          currentPane.currentPath !== candidate.currentPath ||
          currentPane.renamingPath !== null
        ) {
          return;
        }
        if (
          currentPane.selectedEntries.length !== 1 ||
          currentPane.selectedEntries[0].path !== candidate.entryPath
        ) {
          return;
        }

        currentPane.startRename();
      }, CLICK_RENAME_DELAY_MS);
    },
    [clearTimer, isPaneCurrentlyActive],
  );

  return {
    handleRowPointerDown,
    handleRowClick,
    cancelClickRename,
  };
}

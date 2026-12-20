import {
  MouseEvent,
  PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertDialog } from "./components/AlertDialog";
import { CellTooltip } from "./components/CellTooltip";
import { ConflictDialog } from "./components/ConflictDialog";
import { ContextMenu } from "./components/ContextMenu";
import { DragGhost } from "./components/DragGhost";
import { FilePane } from "./components/FilePane";
import { QuickPreviewModal } from "./components/QuickPreviewModal";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Toast } from "./components/Toast";
import { useCellTooltip } from "./hooks/useCellTooltip";
import { useClickRename } from "./hooks/useClickRename";
import { useDirectoryTree } from "./hooks/useDirectoryTree";
import { useExternalDragOut } from "./hooks/useExternalDragOut";
import { useExternalFileDrop } from "./hooks/useExternalFileDrop";
import { useFileOperations } from "./hooks/useFileOperations";
import { useFileWatcher } from "./hooks/useFileWatcher";
import { useInternalDragDrop } from "./hooks/useInternalDragDrop";
import { useMarqueeSelection } from "./hooks/useMarqueeSelection";
import { usePane } from "./hooks/usePane";
import { useQuickAccess } from "./hooks/useQuickAccess";
import { useShowHiddenFiles } from "./hooks/useShowHiddenFiles";
import { useSidebarWidth } from "./hooks/useSidebarWidth";
import { useSpringLoadedTab } from "./hooks/useSpringLoadedTab";
import { useToast } from "./hooks/useToast";
import { useTypeAheadSelection } from "./hooks/useTypeAheadSelection";
import { useVolumes } from "./hooks/useVolumes";
import {
  DragItem,
  DropTarget,
  ExternalCopyProgress,
  ExternalDropIndicatorInfo,
  SpringLoadDragSource,
} from "./types/dnd";
import {
  BeginSelfOperation,
  ColumnHeaderContextMenuTarget,
  ColumnWidthActions,
  ContextMenuItem,
  FileEntry,
  FsChangedPayload,
  QuickAccessItem,
  SidebarContextMenuTarget,
  SidebarFocusedFolder,
  SidebarRenameTarget,
  SubdirectoryEntry,
  TransferMode,
  VolumeInfo,
} from "./types/file";
import {
  AlertDialogState,
  AppContextMenuState,
  BeforeNavigateContext,
  PaneController,
  PaneId,
  RefreshAfterOperationOptions,
} from "./types/pane";
import { TabItem } from "./types/tab";
import { isCrossVolumeTransfer, resolveDropTargetLabel } from "./utils/dnd";
import {
  isMissingDirectoryError,
  resolveFallbackParentDir,
} from "./utils/directory";
import {
  getBaseName,
  getParentDir,
  isSameOrDescendantPath,
  normalizePath,
  replacePathPrefix,
} from "./utils/path";
import { isTypeAheadResetKey } from "./utils/typeAhead";
import "./App.css";

const MIN_SPLIT_RATIO = 25;
const MAX_SPLIT_RATIO = 75;

/** テキスト入力中にショートカットが誤爆しないか判定する */
function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/** フォーカス中のツリーフォルダが現在展開・表示中か判定する */
function isSidebarFolderVisibleInTree(
  target: SidebarFocusedFolder,
  expandedPaths: ReadonlySet<string>,
  childrenMap: Record<string, SubdirectoryEntry[]>,
): boolean {
  const normalizedRoot = normalizePath(target.rootPath);
  const normalizedTarget = normalizePath(target.path);
  if (
    normalizedRoot.length === 0 ||
    normalizedTarget.length === 0 ||
    normalizedTarget === normalizedRoot ||
    !isSameOrDescendantPath(normalizedRoot, normalizedTarget)
  ) {
    return false;
  }

  const parentDir = getParentDir(normalizedTarget);
  if (
    parentDir.length === 0 ||
    parentDir === normalizedTarget ||
    !expandedPaths.has(parentDir)
  ) {
    return false;
  }

  const siblings = childrenMap[parentDir];
  if (
    siblings !== undefined &&
    !siblings.some((child) => normalizePath(child.path) === normalizedTarget)
  ) {
    return false;
  }

  let cursor = parentDir;
  while (cursor !== normalizedRoot) {
    const nextParent = getParentDir(cursor);
    if (
      nextParent.length === 0 ||
      nextParent === cursor ||
      !expandedPaths.has(nextParent)
    ) {
      return false;
    }
    cursor = nextParent;
  }

  return true;
}

/** エクスプローラーのルートコンポーネント */
function App() {
  const [homePath, setHomePath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isDualPane, setIsDualPane] = useState(false);
  const [activePaneId, setActivePaneId] = useState<PaneId>("left");
  const [splitRatio, setSplitRatio] = useState(50);
  const [isResizing, setIsResizing] = useState(false);
  const [resizingColumnPaneId, setResizingColumnPaneId] =
    useState<PaneId | null>(null);
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const [contextMenu, setContextMenu] = useState<AppContextMenuState | null>(
    null,
  );
  const [openTabListPaneId, setOpenTabListPaneId] = useState<PaneId | null>(
    null,
  );
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [alertDialog, setAlertDialog] = useState<AlertDialogState | null>(null);
  const [sidebarRenameTarget, setSidebarRenameTarget] =
    useState<SidebarRenameTarget | null>(null);
  const [focusedSidebarFolder, setFocusedSidebarFolder] =
    useState<SidebarFocusedFolder | null>(null);
  const [isMarqueeSelecting, setIsMarqueeSelecting] = useState(false);
  const [isExternalDragging, setIsExternalDragging] = useState(false);
  const [externalCopyProgress, setExternalCopyProgress] =
    useState<ExternalCopyProgress | null>(null);
  const [isTextInputFocused, setIsTextInputFocused] = useState(false);
  const [typeAheadScrollSeq, setTypeAheadScrollSeq] = useState<
    Record<PaneId, number>
  >({
    left: 0,
    right: 0,
  });
  const { showHidden, toggleShowHidden } = useShowHiddenFiles();

  const paneContainerRef = useRef<HTMLDivElement | null>(null);
  const cancelDragRef = useRef<() => void>(() => {});
  const clearExternalDragRef = useRef<() => void>(() => {});
  const updateSpringLoadPointerRef = useRef<
    (source: SpringLoadDragSource, clientX: number, clientY: number) => void
  >(() => {});
  const cancelSpringLoadRef = useRef<(source?: SpringLoadDragSource) => void>(
    () => {},
  );
  const springLoadedTabSwitchRef = useRef<Record<PaneId, string | null>>({
    left: null,
    right: null,
  });
  const cancelClickRenameRef = useRef<() => void>(() => {});
  const resetTypeAheadRef = useRef<() => void>(() => {});
  const cancelMarqueeRef = useRef<() => void>(() => {});
  const cancelMarqueeIfOtherPaneRef = useRef<(paneId: PaneId) => void>(
    () => {},
  );
  const hideTooltipRef = useRef<() => void>(() => {});
  const addressFocusRafRef = useRef<number | null>(null);
  const leftColumnActionsRef = useRef<ColumnWidthActions | null>(null);
  const rightColumnActionsRef = useRef<ColumnWidthActions | null>(null);
  const sidebarActionBusyRef = useRef(false);
  const homePathRef = useRef(homePath);
  homePathRef.current = homePath;
  const beginSelfOperationRef = useRef<BeginSelfOperation>(() => ({
    addDirs: () => {},
    end: () => {},
  }));
  const syncRemovedPathsInClipboardRef = useRef<(paths: string[]) => void>(
    () => {},
  );
  const handlePaneDirectoryMissingRef = useRef<
    (paneId: PaneId, missingPath: string, fallbackPath: string) => void
  >(() => {});
  const syncWatchedDirsNowRef = useRef<(paths: string[]) => Promise<void>>(
    async () => {},
  );
  const handleVolumesUnmountedRef = useRef<
    (unmountedPaths: string[]) => Promise<void>
  >(async () => {});
  const isWatcherDeferredRef = useRef(false);

  useEffect(() => {
    return () => {
      if (addressFocusRafRef.current !== null) {
        window.cancelAnimationFrame(addressFocusRafRef.current);
        addressFocusRafRef.current = null;
      }
    };
  }, []);

  const handleBeforeNavigate = useCallback(
    (paneId: PaneId, context?: BeforeNavigateContext) => {
      const isSpringLoadedSwitch =
        context?.kind === "tabSwitch" &&
        springLoadedTabSwitchRef.current[paneId] === context.tabId;

      if (isSpringLoadedSwitch) {
        springLoadedTabSwitchRef.current[paneId] = null;
      } else {
        springLoadedTabSwitchRef.current[paneId] = null;
        cancelDragRef.current();
        clearExternalDragRef.current();
      }

      setContextMenu(null);
      setOpenTabListPaneId(null);
      setIsPreviewOpen(false);
      setSidebarRenameTarget(null);
      cancelClickRenameRef.current();
      resetTypeAheadRef.current();
      cancelMarqueeRef.current();
      hideTooltipRef.current();
    },
    [],
  );

  const handleLeftBeforeNavigate = useCallback(
    (context?: BeforeNavigateContext) => {
      handleBeforeNavigate("left", context);
    },
    [handleBeforeNavigate],
  );

  const handleRightBeforeNavigate = useCallback(
    (context?: BeforeNavigateContext) => {
      handleBeforeNavigate("right", context);
    },
    [handleBeforeNavigate],
  );

  const leftPane = usePane({
    initialLoading: true,
    homePath,
    showHidden,
    onError: setError,
    onBeforeNavigate: handleLeftBeforeNavigate,
    onDirectoryMissing: (missingPath, fallbackPath) => {
      handlePaneDirectoryMissingRef.current("left", missingPath, fallbackPath);
    },
  });

  const rightPane = usePane({
    initialLoading: false,
    homePath,
    showHidden,
    onError: setError,
    onBeforeNavigate: handleRightBeforeNavigate,
    onDirectoryMissing: (missingPath, fallbackPath) => {
      handlePaneDirectoryMissingRef.current("right", missingPath, fallbackPath);
    },
  });

  const leftPaneRef = useRef<PaneController>(leftPane);
  leftPaneRef.current = leftPane;
  const rightPaneRef = useRef<PaneController>(rightPane);
  rightPaneRef.current = rightPane;
  const isDualPaneRef = useRef(isDualPane);
  isDualPaneRef.current = isDualPane;
  const activePaneIdRef = useRef<PaneId>(activePaneId);
  activePaneIdRef.current = activePaneId;

  const getPane = useCallback((paneId: PaneId): PaneController => {
    return paneId === "right" ? rightPaneRef.current : leftPaneRef.current;
  }, []);

  const activePane =
    activePaneId === "right" && isDualPane ? rightPane : leftPane;
  const activePaneRef = useRef<PaneController>(activePane);
  activePaneRef.current = activePane;
  const isPreviewOpenRef = useRef(isPreviewOpen);
  isPreviewOpenRef.current = isPreviewOpen;

  const {
    roots,
    expandedPaths,
    childrenMap,
    loadingPaths,
    toggleExpand,
    syncWithCurrentPath,
    refreshTreePaths,
    refreshExpandedTreePaths,
    refreshAllExpandedPaths,
    expandAndLoadPath,
    applyRenamedPath,
    applyRemovedPath,
  } = useDirectoryTree(homePath);

  const {
    volumes,
    volumesLoaded,
    ejectingPaths: ejectingVolumePaths,
    isVolumeEjecting,
    ejectVolume,
  } = useVolumes({
    onVolumesUnmounted: (unmountedPaths) =>
      handleVolumesUnmountedRef.current(unmountedPaths),
  });
  const volumesRef = useRef<VolumeInfo[]>(volumes);
  volumesRef.current = volumes;

  const isVolumeMountUnavailable = useCallback(
    async (targetPath: string, fallbackPath?: string): Promise<boolean> => {
      const normalized = normalizePath(targetPath);
      if (!normalized.startsWith("/Volumes/")) {
        return false;
      }
      const rest = normalized.slice("/Volumes/".length);
      if (rest.length === 0) {
        return false;
      }
      const slashIndex = rest.indexOf("/");
      const volName = slashIndex < 0 ? rest : rest.slice(0, slashIndex);
      if (volName.length === 0) {
        return false;
      }
      const volumeRoot = `/Volumes/${volName}`;

      if (
        fallbackPath !== undefined &&
        normalizePath(fallbackPath) === "/Volumes"
      ) {
        return true;
      }

      const rootKey = volumeRoot.normalize("NFC");
      const hasMounted = volumesRef.current.some(
        (volume) => normalizePath(volume.path).normalize("NFC") === rootKey,
      );
      if (!hasMounted) {
        return true;
      }

      try {
        await invoke("list_subdirectories", { path: volumeRoot });
        return false;
      } catch (err) {
        return isMissingDirectoryError(err);
      }
    },
    [],
  );

  const {
    quickAccessItems,
    initializeQuickAccess,
    addCustomQuickAccess,
    removeCustomQuickAccess,
    removeCustomQuickAccessById,
    syncTrashedPath: syncQuickAccessTrashedPath,
    syncRenamedPath: syncQuickAccessRenamedPath,
    pruneMissingCustomPaths,
    isDefaultQuickAccessPath,
    isCustomQuickAccessPath,
  } = useQuickAccess({ volumes, volumesLoaded });

  const clearSidebarFolderFocus = useCallback(() => {
    setFocusedSidebarFolder(null);
  }, []);

  useEffect(() => {
    if (focusedSidebarFolder === null) {
      return;
    }
    if (
      !isSidebarFolderVisibleInTree(
        focusedSidebarFolder,
        expandedPaths,
        childrenMap,
      )
    ) {
      setFocusedSidebarFolder(null);
    }
  }, [focusedSidebarFolder, expandedPaths, childrenMap]);

  const handlePathRenamed = useCallback(
    (oldPath: string, newPath: string) => {
      leftPaneRef.current.syncRenamedPath(oldPath, newPath);
      if (isDualPaneRef.current) {
        rightPaneRef.current.syncRenamedPath(oldPath, newPath);
      }
      applyRenamedPath(oldPath, newPath);
      syncQuickAccessRenamedPath(oldPath, newPath);
      setFocusedSidebarFolder((prev) => {
        if (prev === null || !isSameOrDescendantPath(oldPath, prev.path)) {
          return prev;
        }
        const nextPath = replacePathPrefix(prev.path, oldPath, newPath);
        if (nextPath === prev.path) {
          return prev;
        }
        return {
          ...prev,
          path: nextPath,
          name: getBaseName(nextPath) || prev.name,
        };
      });
    },
    [applyRenamedPath, syncQuickAccessRenamedPath],
  );

  const handlePathTrashed = useCallback(
    (trashedPath: string, fallbackPath: string) => {
      leftPaneRef.current.evacuateTrashedPath(trashedPath, fallbackPath);
      if (isDualPaneRef.current) {
        rightPaneRef.current.evacuateTrashedPath(trashedPath, fallbackPath);
      }
      applyRemovedPath(trashedPath);
      syncQuickAccessTrashedPath(trashedPath);
      setFocusedSidebarFolder((prev) =>
        prev !== null && isSameOrDescendantPath(trashedPath, prev.path)
          ? null
          : prev,
      );
    },
    [applyRemovedPath, syncQuickAccessTrashedPath],
  );

  const refreshAfterFileOperation = useCallback(
    async (
      targetPaneId: PaneId,
      nextSelectedPaths?: string[],
      extraTreePaths: string[] = [],
      options?: RefreshAfterOperationOptions,
    ) => {
      if (options?.onlyMatchingDir !== undefined) {
        const normalizedMatchDir = normalizePath(options.onlyMatchingDir);
        const paneTasks: Promise<void>[] = [];

        if (
          normalizePath(leftPaneRef.current.currentPath) === normalizedMatchDir
        ) {
          paneTasks.push(
            leftPaneRef.current.refreshDirectory(
              targetPaneId === "left" ? nextSelectedPaths : undefined,
            ),
          );
        }

        if (
          isDualPaneRef.current &&
          normalizePath(rightPaneRef.current.currentPath) === normalizedMatchDir
        ) {
          paneTasks.push(
            rightPaneRef.current.refreshDirectory(
              targetPaneId === "right" ? nextSelectedPaths : undefined,
            ),
          );
        }

        // 一覧反映を優先しつつ、ツリー更新のバックグラウンド処理で未処理 rejection が起きないよう捕捉する
        const treePromise = refreshTreePaths(extraTreePaths).catch(() => {});

        if (options.prioritizePaneRefresh && paneTasks.length > 0) {
          await Promise.all(paneTasks);
          return;
        }

        await Promise.all([...paneTasks, treePromise]);
        return;
      }

      const targetPane = getPane(targetPaneId);
      const tasks: Promise<void>[] = [
        targetPane.refreshDirectory(nextSelectedPaths),
      ];

      if (isDualPaneRef.current) {
        const otherPaneId: PaneId = targetPaneId === "left" ? "right" : "left";
        tasks.push(getPane(otherPaneId).refreshDirectory());
      }

      const treePaths = [
        leftPaneRef.current.currentPath,
        ...(isDualPaneRef.current ? [rightPaneRef.current.currentPath] : []),
        ...extraTreePaths,
      ];
      tasks.push(refreshTreePaths(treePaths));

      await Promise.all(tasks);
    },
    [getPane, refreshTreePaths],
  );

  const beginSelfOperationProxy = useCallback<BeginSelfOperation>(
    (dirs) => beginSelfOperationRef.current(dirs),
    [],
  );

  const { toast, showToast } = useToast();

  const {
    clipboard,
    externalClipboard,
    hasPasteableClipboard,
    conflictPrompt,
    isUndoing,
    copyItems,
    cutItems,
    copySelected,
    cutSelected,
    clearClipboard,
    syncOsClipboard,
    syncRemovedPathsInClipboard,
    transferEntries,
    pasteToDirectory,
    paste,
    resolveConflict,
    commitRename,
    createNewFolder,
    createNewTextFile,
    createFolderInDirectory,
    renameFolderFromSidebar,
    trashFolderFromSidebar,
    trashSelected,
    undoLastAction,
    copyPathTexts,
    copyPaths,
  } = useFileOperations({
    activePaneId,
    homePath,
    getPane,
    refreshAfterFileOperation,
    onPathRenamed: handlePathRenamed,
    onPathTrashed: handlePathTrashed,
    beginSelfOperation: beginSelfOperationProxy,
    onError: setError,
    showToast,
  });
  syncRemovedPathsInClipboardRef.current = syncRemovedPathsInClipboard;

  handlePaneDirectoryMissingRef.current = (
    paneId,
    missingPath,
    fallbackPath,
  ) => {
    if (isDualPaneRef.current) {
      const otherPane =
        paneId === "left" ? rightPaneRef.current : leftPaneRef.current;
      const otherActive = otherPane.tabs.find(
        (tab) => tab.id === otherPane.activeTabId,
      );
      const otherNeedsRefresh =
        otherActive !== undefined &&
        isSameOrDescendantPath(missingPath, otherActive.currentPath);
      otherPane.evacuateTrashedPath(missingPath, fallbackPath);
      if (otherNeedsRefresh) {
        void otherPane.refreshDirectory();
      }
    }

    applyRemovedPath(missingPath);
    syncRemovedPathsInClipboard([missingPath]);
    void refreshExpandedTreePaths([
      getParentDir(missingPath),
      fallbackPath,
    ]).catch(() => {});

    void (async () => {
      if (!(await isVolumeMountUnavailable(missingPath, fallbackPath))) {
        syncQuickAccessTrashedPath(missingPath);
      }
    })();
  };

  useEffect(() => {
    const handleWindowFocus = () => {
      void syncOsClipboard();
      void pruneMissingCustomPaths();
      if (!isWatcherDeferredRef.current) {
        void refreshAllExpandedPaths().catch(() => {});
      }
    };
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, [syncOsClipboard, pruneMissingCustomPaths, refreshAllExpandedPaths]);

  const handleSidebarNavigate = useCallback(
    async (targetPane: PaneController, path: string) => {
      const result = await targetPane.navigateTo(path, { mode: "push" });
      if (result.status === "failed") {
        const normalizedTarget = normalizePath(path);
        setFocusedSidebarFolder((prev) =>
          prev !== null && normalizePath(prev.path) === normalizedTarget
            ? null
            : prev,
        );
      }
      if (
        result.status === "failed" &&
        isMissingDirectoryError(result.error) &&
        isCustomQuickAccessPath(path) &&
        !(await isVolumeMountUnavailable(path))
      ) {
        syncQuickAccessTrashedPath(path);
      }
    },
    [
      isCustomQuickAccessPath,
      isVolumeMountUnavailable,
      syncQuickAccessTrashedPath,
    ],
  );

  const handleBeforeDragOutStart = useCallback(() => {
    clearExternalDragRef.current();
    setContextMenu(null);
    setOpenTabListPaneId(null);
    hideTooltipRef.current();
    cancelClickRenameRef.current();
  }, []);

  const { isDraggingOut, shouldBlockExternalDrop, startExternalDragOut } =
    useExternalDragOut({
      onBeforeStart: handleBeforeDragOutStart,
      onError: setError,
    });

  const isAnyRenaming =
    leftPane.renamingPath !== null ||
    rightPane.renamingPath !== null ||
    sidebarRenameTarget !== null;
  const isColumnResizing = resizingColumnPaneId !== null;
  const isAnyResizing = isResizing || isColumnResizing || isSidebarResizing;
  const isDragDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    isPreviewOpen ||
    isAnyResizing ||
    isMarqueeSelecting ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const handleColumnResizeChange = useCallback(
    (paneId: PaneId, resizing: boolean) => {
      setResizingColumnPaneId((prev) => {
        if (resizing) {
          return paneId;
        }
        return prev === paneId ? null : prev;
      });
    },
    [],
  );

  const getColumnActions = useCallback(
    (paneId: PaneId): ColumnWidthActions | null => {
      return paneId === "right"
        ? rightColumnActionsRef.current
        : leftColumnActionsRef.current;
    },
    [],
  );

  const activateDropTargetPane = useCallback((target: DropTarget) => {
    if (!isDualPaneRef.current) {
      return;
    }
    if (
      (target.kind !== "paneArea" && target.kind !== "folderRow") ||
      target.paneId === undefined
    ) {
      return;
    }
    const targetPaneId = target.paneId;
    if (activePaneIdRef.current === targetPaneId) {
      return;
    }
    activePaneIdRef.current = targetPaneId;
    setActivePaneId(targetPaneId);
  }, []);

  const handleInternalDrop = useCallback(
    (items: DragItem[], target: DropTarget, mode: TransferMode) => {
      activateDropTargetPane(target);
      const sourcePaths = items.map((item) => item.path);
      const sourceIsDirMap = Object.fromEntries(
        items.map((item) => [item.path, item.isDir]),
      );
      const effectiveMode: TransferMode = isCrossVolumeTransfer(
        sourcePaths,
        target.path,
        volumesRef.current,
      )
        ? "copy"
        : mode;
      void transferEntries({
        sourcePaths,
        destDir: target.path,
        mode: effectiveMode,
        targetPaneId: target.paneId ?? activePaneId,
        sourceIsDirMap,
      });
    },
    [activateDropTargetPane, transferEntries, activePaneId],
  );

  const handleInternalDragPointerMove = useCallback(
    (clientX: number, clientY: number) => {
      updateSpringLoadPointerRef.current("internal", clientX, clientY);
    },
    [],
  );

  const handleInternalDragPointerEnd = useCallback(() => {
    springLoadedTabSwitchRef.current.left = null;
    springLoadedTabSwitchRef.current.right = null;
    cancelSpringLoadRef.current("internal");
  }, []);

  const { dragState, isDragging, handleRowPointerDown, cancelDrag } =
    useInternalDragDrop({
      disabled: isDragDisabled,
      volumes,
      getPane,
      onDrop: handleInternalDrop,
      onDragOut: startExternalDragOut,
      onDragPointerMove: handleInternalDragPointerMove,
      onDragPointerEnd: handleInternalDragPointerEnd,
    });
  cancelDragRef.current = cancelDrag;

  const isClickRenameDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    isPreviewOpen ||
    isDragging ||
    isAnyResizing ||
    isMarqueeSelecting ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const {
    handleRowPointerDown: handleClickRenamePointerDown,
    handleRowClick: handleClickRenameClick,
    cancelClickRename,
  } = useClickRename({
    disabled: isClickRenameDisabled,
    activePaneId,
    isDualPane,
    getPane,
  });
  cancelClickRenameRef.current = cancelClickRename;

  const handleFileRowPointerDown = useCallback(
    (
      paneId: PaneId,
      event: PointerEvent<HTMLTableRowElement>,
      entry: FileEntry,
    ) => {
      handleClickRenamePointerDown(paneId, event, entry);
      handleRowPointerDown(paneId, event, entry);
    },
    [handleClickRenamePointerDown, handleRowPointerDown],
  );

  useEffect(() => {
    cancelClickRename();
  }, [
    activePaneId,
    isDualPane,
    showHidden,
    leftPane.currentPath,
    rightPane.currentPath,
    leftPane.activeTabId,
    rightPane.activeTabId,
    leftPane.sort,
    rightPane.sort,
    cancelClickRename,
  ]);

  const initializeLeftPane = leftPane.initialize;

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      try {
        const [quickItems, fallbackHomeDir] = await Promise.all([
          invoke<QuickAccessItem[]>("get_quick_access"),
          invoke<string>("get_home_dir"),
        ]);

        if (cancelled) {
          return;
        }

        const homeItem = quickItems.find((item) => item.id === "home");
        const initialHome = homeItem?.path ?? fallbackHomeDir;

        void initializeQuickAccess(quickItems);
        setHomePath(initialHome);
        initializeLeftPane(initialHome);
      } catch (err) {
        if (!cancelled) {
          setError(String(err));
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
    };
  }, [initializeLeftPane, initializeQuickAccess]);

  useEffect(() => {
    if (activePane.currentPath.length > 0 && homePath.length > 0) {
      syncWithCurrentPath(activePane.currentPath);
    }
  }, [activePane.currentPath, homePath, syncWithCurrentPath]);

  const isColumnResizeDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    isPreviewOpen ||
    isDragging ||
    isResizing ||
    isSidebarResizing ||
    isMarqueeSelecting ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const isSidebarResizeDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    isPreviewOpen ||
    isDragging ||
    isResizing ||
    isColumnResizing ||
    isMarqueeSelecting ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const handleSidebarResizeBeforeStart = useCallback(() => {
    hideTooltipRef.current();
    cancelClickRenameRef.current();
  }, []);

  const {
    width: sidebarWidth,
    minWidth: minSidebarWidth,
    maxWidth: maxSidebarWidth,
    handleResizePointerDown: handleSidebarResizePointerDown,
    resetSidebarWidth,
  } = useSidebarWidth({
    isDualPane,
    disabled: isSidebarResizeDisabled,
    onBeforeStart: handleSidebarResizeBeforeStart,
    onResizeStateChange: setIsSidebarResizing,
  });

  const isOverlayBlocked =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    isPreviewOpen ||
    isDragging ||
    isAnyResizing ||
    isMarqueeSelecting ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const isTooltipDisabled =
    isOverlayBlocked || contextMenu !== null || openTabListPaneId !== null;

  const {
    tooltip: cellTooltip,
    handleCellMouseEnter,
    handleCellMouseLeave,
    hideTooltip,
  } = useCellTooltip({ disabled: isTooltipDisabled });
  hideTooltipRef.current = hideTooltip;

  useEffect(() => {
    if (conflictPrompt !== null || alertDialog !== null) {
      setContextMenu(null);
      setOpenTabListPaneId(null);
      setIsPreviewOpen(false);
      setSidebarRenameTarget(null);
    }
  }, [conflictPrompt, alertDialog]);

  useEffect(() => {
    if (
      isAnyRenaming ||
      isPreviewOpen ||
      isDragging ||
      isAnyResizing ||
      isMarqueeSelecting ||
      isExternalDragging ||
      isDraggingOut
    ) {
      setContextMenu(null);
      setOpenTabListPaneId(null);
    }
  }, [
    isAnyRenaming,
    isPreviewOpen,
    isDragging,
    isAnyResizing,
    isMarqueeSelecting,
    isExternalDragging,
    isDraggingOut,
  ]);

  useEffect(() => {
    if (isAnyRenaming) {
      setIsResizing(false);
      setFocusedSidebarFolder(null);
    }
  }, [isAnyRenaming]);

  useEffect(() => {
    if (isPreviewOpen && activePane.activeSelectedEntry === null) {
      setIsPreviewOpen(false);
    }
  }, [isPreviewOpen, activePane.activeSelectedEntry]);

  useEffect(() => {
    if (!isResizing) {
      return;
    }

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const container = paneContainerRef.current;
      if (container === null) {
        return;
      }
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const nextRatio = ((event.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(
        MAX_SPLIT_RATIO,
        Math.max(MIN_SPLIT_RATIO, nextRatio),
      );
      setSplitRatio(clamped);
    };

    const stopResizing = () => {
      setIsResizing(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", stopResizing);
    window.addEventListener("blur", stopResizing);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", stopResizing);
      window.removeEventListener("blur", stopResizing);
    };
  }, [isResizing]);

  const activatePane = useCallback(
    (paneId: PaneId) => {
      if (paneId === "right" && !isDualPane) {
        return;
      }
      if (paneId !== activePaneId) {
        cancelClickRenameRef.current();
        cancelMarqueeIfOtherPaneRef.current(paneId);
        setActivePaneId(paneId);
        setContextMenu(null);
        setOpenTabListPaneId(null);
        setIsPreviewOpen(false);
      }
    },
    [isDualPane, activePaneId],
  );

  const isMarqueeDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    isPreviewOpen ||
    isDragging ||
    isAnyResizing ||
    isExternalDragging ||
    isDraggingOut ||
    isUndoing;

  const handleMarqueeStart = useCallback(() => {
    cancelClickRenameRef.current();
  }, []);

  const {
    marqueeVisual,
    isHoverSuppressed: isMarqueeHoverSuppressed,
    handleListPointerDown,
    cancelMarqueeSelection,
    cancelMarqueeIfOtherPane,
  } = useMarqueeSelection({
    disabled: isMarqueeDisabled,
    getPane,
    onActivatePane: activatePane,
    onMarqueeStart: handleMarqueeStart,
    onMarqueeStateChange: setIsMarqueeSelecting,
  });
  cancelMarqueeRef.current = cancelMarqueeSelection;
  cancelMarqueeIfOtherPaneRef.current = cancelMarqueeIfOtherPane;

  useEffect(() => {
    cancelMarqueeSelection();
  }, [
    isDualPane,
    leftPane.currentPath,
    rightPane.currentPath,
    leftPane.activeTabId,
    rightPane.activeTabId,
    leftPane.sort,
    rightPane.sort,
    cancelMarqueeSelection,
  ]);

  const isExternalDropDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    isPreviewOpen ||
    isDragging ||
    isAnyResizing ||
    isMarqueeSelecting ||
    externalCopyProgress !== null ||
    isDraggingOut ||
    isUndoing;

  const handleExternalDragEnter = useCallback(() => {
    setContextMenu(null);
    setOpenTabListPaneId(null);
    hideTooltipRef.current();
    cancelClickRenameRef.current();
  }, []);

  const handleExternalDrop = useCallback(
    async (paths: string[], target: DropTarget) => {
      activateDropTargetPane(target);
      void invoke("focus_window").catch(() => {});
      const placement: ExternalCopyProgress["placement"] =
        target.kind === "folderRow" || target.kind === "paneArea"
          ? target.paneId === "right" && isDualPaneRef.current
            ? "right"
            : "left"
          : "sidebar";

      setExternalCopyProgress({ placement, count: paths.length });
      try {
        await transferEntries({
          sourcePaths: paths,
          destDir: target.path,
          mode: "copy",
          targetPaneId: target.paneId ?? activePaneId,
        });
      } finally {
        setExternalCopyProgress(null);
      }
    },
    [activateDropTargetPane, transferEntries, activePaneId],
  );

  const handleExternalDragPointerMove = useCallback(
    (clientX: number, clientY: number) => {
      updateSpringLoadPointerRef.current("external", clientX, clientY);
    },
    [],
  );

  const handleExternalDragPointerEnd = useCallback(() => {
    springLoadedTabSwitchRef.current.left = null;
    springLoadedTabSwitchRef.current.right = null;
    cancelSpringLoadRef.current("external");
  }, []);

  const { externalDropState, clearExternalDrag } = useExternalFileDrop({
    disabled: isExternalDropDisabled,
    shouldIgnoreEvent: shouldBlockExternalDrop,
    onDragEnter: handleExternalDragEnter,
    onDrop: handleExternalDrop,
    onActiveChange: setIsExternalDragging,
    onDragPointerMove: handleExternalDragPointerMove,
    onDragPointerEnd: handleExternalDragPointerEnd,
  });
  clearExternalDragRef.current = clearExternalDrag;

  const isSpringLoadTabDisabled =
    isAnyRenaming ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    isPreviewOpen ||
    isAnyResizing ||
    isMarqueeSelecting ||
    externalCopyProgress !== null ||
    isDraggingOut ||
    isUndoing;

  const handleSpringLoadSwitchTab = useCallback(
    (paneId: PaneId, tabId: string) => {
      if (paneId === "right" && !isDualPaneRef.current) {
        return;
      }
      const targetPane = getPane(paneId);
      if (
        targetPane.activeTabId === tabId ||
        !targetPane.tabs.some((tab) => tab.id === tabId)
      ) {
        return;
      }
      springLoadedTabSwitchRef.current[paneId] = tabId;
      targetPane.selectTab(tabId);
    },
    [getPane],
  );

  const { springLoadTab, updateSpringLoadPointer, cancelSpringLoad } =
    useSpringLoadedTab({
      active: isDragging || isExternalDragging,
      disabled: isSpringLoadTabDisabled,
      isDualPane,
      getPane,
      onSwitchTab: handleSpringLoadSwitchTab,
    });
  updateSpringLoadPointerRef.current = updateSpringLoadPointer;
  cancelSpringLoadRef.current = cancelSpringLoad;

  const watchedPaths = useMemo(() => {
    const candidates = [leftPane.currentPath];
    if (isDualPane) {
      candidates.push(rightPane.currentPath);
    }
    return candidates.filter((path) => path.length > 0);
  }, [leftPane.currentPath, rightPane.currentPath, isDualPane]);

  const isWatcherDeferred =
    isAnyRenaming ||
    isDragging ||
    isDraggingOut ||
    isExternalDragging ||
    externalCopyProgress !== null ||
    isMarqueeSelecting ||
    isAnyResizing ||
    contextMenu !== null ||
    openTabListPaneId !== null ||
    conflictPrompt !== null ||
    alertDialog !== null ||
    isPreviewOpen ||
    isUndoing;
  isWatcherDeferredRef.current = isWatcherDeferred;

  useEffect(() => {
    const syncTextInputFocus = (target: EventTarget | null) => {
      setIsTextInputFocused(isTextInputElement(target));
    };
    const handleFocusIn = (event: FocusEvent) => {
      syncTextInputFocus(event.target);
    };
    const handleFocusOut = (event: FocusEvent) => {
      syncTextInputFocus(event.relatedTarget);
    };

    syncTextInputFocus(document.activeElement);
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("focusout", handleFocusOut);
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
    };
  }, []);

  useEffect(() => {
    setIsTextInputFocused(isTextInputElement(document.activeElement));
  }, [isAnyRenaming, isDualPane]);

  const isToggleHiddenDisabled = isWatcherDeferred || isTextInputFocused;

  const isTypeAheadDisabled =
    isWatcherDeferred ||
    isTextInputFocused ||
    activePane.visibleEntries.length === 0;

  const getEffectiveActivePaneId = useCallback((): PaneId => {
    return activePaneIdRef.current === "right" && isDualPaneRef.current
      ? "right"
      : "left";
  }, []);

  const handleTypeAheadMatchSelected = useCallback((paneId: PaneId) => {
    setTypeAheadScrollSeq((prev) => ({
      ...prev,
      [paneId]: prev[paneId] + 1,
    }));
  }, []);

  const { handleTypeAheadKeyDown, resetTypeAhead } = useTypeAheadSelection({
    disabled: isTypeAheadDisabled,
    getActivePaneId: getEffectiveActivePaneId,
    getPane,
    onMatchSelected: handleTypeAheadMatchSelected,
  });
  resetTypeAheadRef.current = resetTypeAhead;

  useEffect(() => {
    resetTypeAhead();
  }, [
    activePaneId,
    isDualPane,
    showHidden,
    leftPane.currentPath,
    rightPane.currentPath,
    leftPane.activeTabId,
    rightPane.activeTabId,
    leftPane.sort,
    rightPane.sort,
    isAnyRenaming,
    isPreviewOpen,
    conflictPrompt,
    alertDialog,
    contextMenu,
    openTabListPaneId,
    resetTypeAhead,
  ]);

  const handleToggleShowHidden = useCallback(() => {
    if (isToggleHiddenDisabled) {
      return;
    }
    cancelClickRenameRef.current();
    hideTooltipRef.current();
    toggleShowHidden();
  }, [isToggleHiddenDisabled, toggleShowHidden]);

  const handleFsChanged = useCallback(
    async (payload: FsChangedPayload) => {
      const panesToRefresh = new Set<PaneId>();
      const treePathsToRefresh = new Set<string>();
      const removedKeySet = new Set<string>();

      if (payload.removed_dirs.length > 0) {
        syncRemovedPathsInClipboardRef.current(payload.removed_dirs);

        for (const removedPath of payload.removed_dirs) {
          const removedKey = normalizePath(removedPath).normalize("NFC");
          if (removedKey.length > 0) {
            removedKeySet.add(removedKey);
          }

          applyRemovedPath(removedPath);
          setFocusedSidebarFolder((prev) =>
            prev !== null && isSameOrDescendantPath(removedPath, prev.path)
              ? null
              : prev,
          );
          if (!(await isVolumeMountUnavailable(removedPath))) {
            syncQuickAccessTrashedPath(removedPath);
          }

          const leftHasAffected = leftPaneRef.current.tabs.some((tab) =>
            isSameOrDescendantPath(removedPath, tab.currentPath),
          );
          const rightHasAffected =
            isDualPaneRef.current &&
            rightPaneRef.current.tabs.some((tab) =>
              isSameOrDescendantPath(removedPath, tab.currentPath),
            );

          if (!leftHasAffected && !rightHasAffected) {
            continue;
          }

          let fallbackPath = await resolveFallbackParentDir(
            removedPath,
            homePathRef.current,
          );
          if (
            isSameOrDescendantPath("/Volumes", removedPath) &&
            normalizePath(removedPath) !== "/Volumes" &&
            normalizePath(fallbackPath) === "/Volumes"
          ) {
            fallbackPath = homePathRef.current || "/";
          }

          if (leftHasAffected) {
            const leftActive = leftPaneRef.current.tabs.find(
              (tab) => tab.id === leftPaneRef.current.activeTabId,
            );
            if (
              leftActive !== undefined &&
              isSameOrDescendantPath(removedPath, leftActive.currentPath)
            ) {
              panesToRefresh.add("left");
            }
            leftPaneRef.current.evacuateTrashedPath(removedPath, fallbackPath);
          }

          if (rightHasAffected) {
            const rightActive = rightPaneRef.current.tabs.find(
              (tab) => tab.id === rightPaneRef.current.activeTabId,
            );
            if (
              rightActive !== undefined &&
              isSameOrDescendantPath(removedPath, rightActive.currentPath)
            ) {
              panesToRefresh.add("right");
            }
            rightPaneRef.current.evacuateTrashedPath(removedPath, fallbackPath);
          }

          treePathsToRefresh.add(getParentDir(removedPath));
          treePathsToRefresh.add(fallbackPath);
        }
      }

      if (payload.changed_dirs.length > 0) {
        void pruneMissingCustomPaths(payload.changed_dirs);
        const changedKeySet = new Set<string>();
        for (const changedDir of payload.changed_dirs) {
          const key = normalizePath(changedDir).normalize("NFC");
          if (key.length === 0 || removedKeySet.has(key)) {
            continue;
          }
          changedKeySet.add(key);
          treePathsToRefresh.add(changedDir);
        }

        const leftKey = normalizePath(leftPaneRef.current.currentPath).normalize(
          "NFC",
        );
        if (leftKey.length > 0 && changedKeySet.has(leftKey)) {
          panesToRefresh.add("left");
        }

        if (isDualPaneRef.current) {
          const rightKey = normalizePath(
            rightPaneRef.current.currentPath,
          ).normalize("NFC");
          if (rightKey.length > 0 && changedKeySet.has(rightKey)) {
            panesToRefresh.add("right");
          }
        }
      }

      const tasks: Promise<void>[] = [];
      for (const paneId of panesToRefresh) {
        tasks.push(getPane(paneId).refreshDirectory());
      }
      if (treePathsToRefresh.size > 0) {
        tasks.push(
          refreshExpandedTreePaths(Array.from(treePathsToRefresh)).catch(
            () => {},
          ),
        );
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
    },
    [
      applyRemovedPath,
      syncQuickAccessTrashedPath,
      pruneMissingCustomPaths,
      getPane,
      refreshExpandedTreePaths,
      isVolumeMountUnavailable,
    ],
  );

  const { beginSelfOperation, syncWatchedDirsNow } = useFileWatcher({
    watchedPaths,
    isDeferred: isWatcherDeferred,
    onFsChanged: handleFsChanged,
  });
  beginSelfOperationRef.current = beginSelfOperation;
  syncWatchedDirsNowRef.current = syncWatchedDirsNow;

  const evacuateVolumePaths = useCallback(
    async (volumePaths: string[], options?: { skipWatcherSync?: boolean }) => {
      if (volumePaths.length === 0) {
        return;
      }

      const fallbackHome = homePathRef.current || "/";
      let leftNeedsRefresh = false;
      let rightNeedsRefresh = false;

      if (isPreviewOpenRef.current) {
        const currentActivePane = activePaneRef.current;
        const selectedPath = currentActivePane.activeSelectedEntry?.path;
        const affectsPreview = volumePaths.some(
          (volumePath) =>
            isSameOrDescendantPath(volumePath, currentActivePane.currentPath) ||
            (selectedPath !== undefined &&
              isSameOrDescendantPath(volumePath, selectedPath)),
        );
        if (affectsPreview) {
          setIsPreviewOpen(false);
        }
      }

      setSidebarRenameTarget((prev) => {
        if (
          prev !== null &&
          volumePaths.some((volumePath) =>
            isSameOrDescendantPath(volumePath, prev.path),
          )
        ) {
          return null;
        }
        return prev;
      });

      setFocusedSidebarFolder((prev) => {
        if (
          prev !== null &&
          volumePaths.some((volumePath) =>
            isSameOrDescendantPath(volumePath, prev.path),
          )
        ) {
          return null;
        }
        return prev;
      });

      setContextMenu((prev) => {
        if (prev === null) {
          return null;
        }
        if (prev.scope === "sidebar" || prev.scope === "tab") {
          return volumePaths.some((volumePath) =>
            isSameOrDescendantPath(volumePath, prev.target.path),
          )
            ? null
            : prev;
        }
        const targetPanePath = getPane(prev.paneId).currentPath;
        return volumePaths.some((volumePath) =>
          isSameOrDescendantPath(volumePath, targetPanePath),
        )
          ? null
          : prev;
      });

      for (const volumePath of volumePaths) {
        if (leftPaneRef.current.evacuateTrashedPath(volumePath, fallbackHome)) {
          leftNeedsRefresh = true;
        }
        if (
          isDualPaneRef.current &&
          rightPaneRef.current.evacuateTrashedPath(volumePath, fallbackHome)
        ) {
          rightNeedsRefresh = true;
        }
        applyRemovedPath(volumePath);
      }

      syncRemovedPathsInClipboardRef.current(volumePaths);

      if (!options?.skipWatcherSync) {
        const nextWatchCandidates = [leftPaneRef.current.currentPath];
        if (isDualPaneRef.current) {
          nextWatchCandidates.push(rightPaneRef.current.currentPath);
        }
        const nextWatchedPaths = nextWatchCandidates
          .filter((path) => path.length > 0)
          .map((path) =>
            volumePaths.some((volumePath) =>
              isSameOrDescendantPath(volumePath, path),
            )
              ? fallbackHome
              : path,
          );
        await syncWatchedDirsNowRef.current(nextWatchedPaths);
      }

      const refreshTasks: Promise<void>[] = [];
      if (leftNeedsRefresh) {
        refreshTasks.push(leftPaneRef.current.refreshDirectory());
      }
      if (rightNeedsRefresh) {
        refreshTasks.push(rightPaneRef.current.refreshDirectory());
      }
      refreshTasks.push(
        refreshExpandedTreePaths(["/Volumes"]).catch(() => {}),
      );
      await Promise.all(refreshTasks);
    },
    [applyRemovedPath, getPane, refreshExpandedTreePaths],
  );

  const handleVolumesUnmounted = useCallback(
    async (unmountedPaths: string[]) => {
      await evacuateVolumePaths(unmountedPaths);
    },
    [evacuateVolumePaths],
  );
  handleVolumesUnmountedRef.current = handleVolumesUnmounted;

  const handleEjectVolume = useCallback(
    async (volume: VolumeInfo) => {
      if (!volume.is_ejectable) {
        return;
      }
      if (conflictPrompt !== null || alertDialog !== null) {
        return;
      }

      setContextMenu(null);
      setOpenTabListPaneId(null);
      hideTooltipRef.current();
      cancelClickRenameRef.current();

      const result = await ejectVolume(volume, async () => {
        await evacuateVolumePaths([volume.path]);
      });

      if (result.status === "failed") {
        setAlertDialog({
          title: "取り出しに失敗しました",
          message: result.error,
        });
      }
    },
    [conflictPrompt, alertDialog, ejectVolume, evacuateVolumePaths],
  );

  const toggleDualPane = useCallback(() => {
    setContextMenu(null);
    setOpenTabListPaneId(null);
    setIsPreviewOpen(false);
    setSidebarRenameTarget(null);
    setFocusedSidebarFolder(null);
    leftPane.cancelRename();
    rightPane.cancelRename();
    springLoadedTabSwitchRef.current = { left: null, right: null };
    cancelDragRef.current();
    clearExternalDragRef.current();
    cancelClickRenameRef.current();
    resetTypeAheadRef.current();
    cancelMarqueeRef.current();
    hideTooltipRef.current();

    if (isDualPane) {
      if (activePaneId === "right") {
        const rightSnapshot = rightPane.getPaneSnapshot();
        if (rightSnapshot.tabs.length > 0) {
          leftPane.adoptPaneSnapshot(rightSnapshot);
        }
        setError(null);
      }
      rightPane.reset();
      isDualPaneRef.current = false;
      activePaneIdRef.current = "left";
      setIsDualPane(false);
      setActivePaneId("left");
      setIsResizing(false);
      setResizingColumnPaneId((prev) => (prev === "right" ? null : prev));
      return;
    }

    const initialPath = leftPane.currentPath || homePath;
    if (initialPath.length === 0) {
      return;
    }
    rightPane.initialize(initialPath);
    setIsDualPane(true);
  }, [isDualPane, activePaneId, leftPane, homePath, rightPane]);

  const handleOpenWithDefaultApp = useCallback(async (entry: FileEntry) => {
    setError(null);
    try {
      await invoke("open_file", { path: entry.path });
    } catch (err) {
      setError(String(err));
    }
  }, []);

  const handleOpenInTerminal = useCallback(async (targetPath: string) => {
    if (targetPath.length === 0) {
      return;
    }
    setError(null);
    try {
      await invoke("open_in_terminal", { path: targetPath });
    } catch (err) {
      setError(String(err));
    }
  }, []);

  const handleOpenInFinder = useCallback(
    async (targetPath: string, reveal: boolean) => {
      if (targetPath.length === 0) {
        return;
      }
      setError(null);
      try {
        await invoke("open_in_finder", { path: targetPath, reveal });
      } catch (err) {
        setError(String(err));
      }
    },
    [],
  );

  const handleRowContextMenu = useCallback(
    (
      paneId: PaneId,
      event: MouseEvent<HTMLTableRowElement>,
      entry: FileEntry,
    ) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      void syncOsClipboard();
      setActivePaneId(paneId);
      setOpenTabListPaneId(null);
      setIsPreviewOpen(false);
      getPane(paneId).handleRowContextMenuSelect(entry.path);
      setContextMenu({
        scope: "pane",
        paneId,
        x: event.clientX,
        y: event.clientY,
        target: { kind: "entry", entry },
      });
    },
    [isOverlayBlocked, isDualPane, syncOsClipboard, getPane],
  );

  const handleEmptyContextMenu = useCallback(
    (paneId: PaneId, event: MouseEvent<HTMLElement>) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      void syncOsClipboard();
      setActivePaneId(paneId);
      setOpenTabListPaneId(null);
      setIsPreviewOpen(false);
      getPane(paneId).clearSelection();
      setContextMenu({
        scope: "pane",
        paneId,
        x: event.clientX,
        y: event.clientY,
        target: { kind: "empty" },
      });
    },
    [isOverlayBlocked, isDualPane, syncOsClipboard, getPane],
  );

  const handleSidebarContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>, target: SidebarContextMenuTarget) => {
      if (isOverlayBlocked) {
        return;
      }
      void syncOsClipboard();
      setOpenTabListPaneId(null);
      if (target.kind === "treeFolder") {
        setFocusedSidebarFolder({
          rootPath: target.rootPath,
          path: target.path,
          name: target.name,
        });
      } else {
        setFocusedSidebarFolder(null);
      }
      setContextMenu({
        scope: "sidebar",
        x: event.clientX,
        y: event.clientY,
        target,
      });
    },
    [isOverlayBlocked, syncOsClipboard],
  );

  const handleSidebarCreateFolder = useCallback(
    async (
      target: Extract<
        SidebarContextMenuTarget,
        { kind: "treeRoot" | "treeFolder" }
      >,
    ) => {
      if (isOverlayBlocked || sidebarActionBusyRef.current) {
        return;
      }
      if (target.kind === "treeRoot" && target.path === "/") {
        return;
      }

      sidebarActionBusyRef.current = true;
      const selfOp = beginSelfOperationRef.current([target.path]);
      try {
        const createdPath = await createFolderInDirectory(target.path);
        if (createdPath === null) {
          return;
        }
        await Promise.all([
          expandAndLoadPath(target.path),
          refreshAfterFileOperation(activePaneId, undefined, [target.path]),
        ]);
        setFocusedSidebarFolder(null);
        setSidebarRenameTarget({
          rootPath: target.rootPath,
          path: createdPath,
        });
      } finally {
        selfOp.end();
        sidebarActionBusyRef.current = false;
      }
    },
    [
      isOverlayBlocked,
      createFolderInDirectory,
      expandAndLoadPath,
      refreshAfterFileOperation,
      activePaneId,
    ],
  );

  const handleSidebarStartRename = useCallback(
    (target: Extract<SidebarContextMenuTarget, { kind: "treeFolder" }>) => {
      if (isOverlayBlocked || sidebarActionBusyRef.current) {
        return;
      }
      setError(null);
      setFocusedSidebarFolder(null);
      setSidebarRenameTarget({
        rootPath: target.rootPath,
        path: target.path,
      });
    },
    [isOverlayBlocked],
  );

  const handleSidebarRenameCommit = useCallback(
    (targetPath: string, newName: string) => {
      setSidebarRenameTarget(null);
      void renameFolderFromSidebar(targetPath, newName);
    },
    [renameFolderFromSidebar],
  );

  const handleSidebarRenameCancel = useCallback(() => {
    const currentTarget = sidebarRenameTarget;
    setSidebarRenameTarget(null);
    if (currentTarget !== null) {
      void refreshAfterFileOperation(activePaneId, undefined, [
        getParentDir(currentTarget.path),
      ]);
    }
  }, [sidebarRenameTarget, refreshAfterFileOperation, activePaneId]);

  const handleSidebarMoveToTrash = useCallback(
    async (
      target: Extract<SidebarContextMenuTarget, { kind: "treeFolder" }>,
    ) => {
      if (isOverlayBlocked || sidebarActionBusyRef.current) {
        return;
      }
      sidebarActionBusyRef.current = true;
      try {
        await trashFolderFromSidebar(target.path);
      } finally {
        sidebarActionBusyRef.current = false;
      }
    },
    [isOverlayBlocked, trashFolderFromSidebar],
  );

  const handleToggleTabList = useCallback(
    (paneId: PaneId) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setContextMenu(null);
      setOpenTabListPaneId((prev) => (prev === paneId ? null : paneId));
    },
    [isOverlayBlocked, isDualPane],
  );

  const handleCloseTabList = useCallback(() => {
    setOpenTabListPaneId(null);
  }, []);

  const handleTabContextMenu = useCallback(
    (paneId: PaneId, event: MouseEvent<HTMLDivElement>, tab: TabItem) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setOpenTabListPaneId(null);
      setContextMenu({
        scope: "tab",
        paneId,
        x: event.clientX,
        y: event.clientY,
        target: { tabId: tab.id, path: tab.currentPath },
      });
    },
    [isOverlayBlocked, isDualPane],
  );

  const handleAddressContextMenu = useCallback(
    (paneId: PaneId, event: MouseEvent<HTMLInputElement>) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setOpenTabListPaneId(null);
      setContextMenu({
        scope: "address",
        paneId,
        x: event.clientX,
        y: event.clientY,
      });
    },
    [isOverlayBlocked, isDualPane],
  );

  const handleColumnHeaderContextMenu = useCallback(
    (
      paneId: PaneId,
      event: MouseEvent<HTMLTableCellElement>,
      target: ColumnHeaderContextMenuTarget,
    ) => {
      if (isOverlayBlocked) {
        return;
      }
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setOpenTabListPaneId(null);
      setContextMenu({
        scope: "columnHeader",
        paneId,
        x: event.clientX,
        y: event.clientY,
        target,
      });
    },
    [isOverlayBlocked, isDualPane],
  );

  const handleAddressEditPath = useCallback(
    (paneId: PaneId) => {
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setActivePaneId(paneId);
      getPane(paneId).focusAddressBar();

      if (addressFocusRafRef.current !== null) {
        window.cancelAnimationFrame(addressFocusRafRef.current);
      }
      // メニュー閉鎖後の再描画でもフォーカスと全選択状態が外れないようにする
      addressFocusRafRef.current = window.requestAnimationFrame(() => {
        addressFocusRafRef.current = null;
        getPane(paneId).focusAddressBar();
      });
    },
    [isDualPane, getPane],
  );

  const handleToolbarCreateNewFolder = useCallback(
    (paneId: PaneId) => {
      if (paneId === "right" && !isDualPaneRef.current) {
        return;
      }
      if (isWatcherDeferredRef.current) {
        return;
      }
      const targetPane = getPane(paneId);
      if (targetPane.currentPath.length === 0 || targetPane.loading) {
        return;
      }
      setActivePaneId(paneId);
      targetPane.addressInputRef.current?.blur();
      cancelClickRenameRef.current();
      hideTooltipRef.current();
      void createNewFolder(paneId);
    },
    [createNewFolder, getPane],
  );

  const handleAddressNavigate = useCallback(
    async (paneId: PaneId, path: string) => {
      if (paneId === "right" && !isDualPane) {
        return;
      }
      const targetPane = getPane(paneId);
      const result = await targetPane.navigateTo(path, {
        mode: "push",
        suppressError: true,
      });
      if (result.status === "failed") {
        targetPane.resetAddressInput();
        setAlertDialog({
          title: "パスを開けません",
          message: result.error,
        });
      }
    },
    [isDualPane, getPane],
  );

  const handleAddressPasteAndGo = useCallback(
    async (paneId: PaneId) => {
      if (paneId === "right" && !isDualPane) {
        return;
      }
      setActivePaneId(paneId);
      setError(null);
      const targetPane = getPane(paneId);

      if (
        !navigator.clipboard ||
        typeof navigator.clipboard.readText !== "function"
      ) {
        targetPane.resetAddressInput();
        setAlertDialog({
          title: "パスを開けません",
          message: "この環境ではクリップボードの読み取りに対応していません",
        });
        return;
      }

      let rawText: string;
      try {
        rawText = await navigator.clipboard.readText();
      } catch (err) {
        targetPane.resetAddressInput();
        setAlertDialog({
          title: "パスを開けません",
          message: `クリップボードの読み取りに失敗しました: ${String(err)}`,
        });
        return;
      }

      const trimmed = rawText.trim();
      if (trimmed.length === 0) {
        targetPane.resetAddressInput();
        setAlertDialog({
          title: "パスを開けません",
          message: "クリップボードに有効なパスがありません",
        });
        return;
      }

      targetPane.addressInputRef.current?.blur();
      await handleAddressNavigate(paneId, trimmed);
    },
    [isDualPane, getPane, handleAddressNavigate],
  );

  const cutPaths = useMemo(
    () =>
      clipboard?.mode === "cut"
        ? new Set(clipboard.items.map((item) => item.path))
        : new Set<string>(),
    [clipboard],
  );

  const previewEntry = isPreviewOpen ? activePane.activeSelectedEntry : null;
  const previewIndex = useMemo(() => {
    if (previewEntry === null) {
      return -1;
    }
    return activePane.visibleEntries.findIndex(
      (entry) => entry.path === previewEntry.path,
    );
  }, [previewEntry, activePane.visibleEntries]);

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (contextMenu === null) {
      return [];
    }

    const hasClipboard = hasPasteableClipboard;

    if (contextMenu.scope === "sidebar") {
      const sidebarTarget = contextMenu.target;
      const otherPane = activePaneId === "left" ? rightPane : leftPane;

      if (sidebarTarget.kind === "volume") {
        const targetVolume = sidebarTarget.volume;
        const isEjecting = isVolumeEjecting(targetVolume.path);

        return [
          {
            type: "action",
            id: "sidebar-open",
            label: "開く",
            onSelect: () => {
              void handleSidebarNavigate(activePane, sidebarTarget.path);
            },
          },
          {
            type: "action",
            id: "sidebar-open-in-new-tab",
            label: "新しいタブで開く",
            onSelect: () => {
              activePane.handleOpenInNewTab(sidebarTarget.path);
            },
          },
          ...(isDualPane
            ? [
                {
                  type: "action" as const,
                  id: "sidebar-open-in-other-pane",
                  label: "もう一方のペインで開く",
                  onSelect: () => {
                    void handleSidebarNavigate(otherPane, sidebarTarget.path);
                  },
                },
              ]
            : []),
          {
            type: "action",
            id: "sidebar-open-in-finder",
            label: "Finder で開く",
            disabled: isEjecting,
            onSelect: () => {
              void handleOpenInFinder(sidebarTarget.path, false);
            },
          },
          {
            type: "action",
            id: "sidebar-open-in-terminal",
            label: "ターミナルで開く",
            disabled: isEjecting,
            onSelect: () => {
              void handleOpenInTerminal(sidebarTarget.path);
            },
          },
          { type: "separator", id: "sep-volume-1" },
          {
            type: "action",
            id: "sidebar-paste",
            label: "貼り付け",
            disabled: !hasClipboard,
            onSelect: () => {
              void pasteToDirectory(sidebarTarget.path, activePaneId);
            },
          },
          { type: "separator", id: "sep-volume-2" },
          {
            type: "action",
            id: "sidebar-copy-path",
            label: "パスをコピー",
            onSelect: () => {
              void copyPathTexts([sidebarTarget.path]);
            },
          },
          ...(targetVolume.is_ejectable
            ? [
                { type: "separator" as const, id: "sep-volume-3" },
                {
                  type: "action" as const,
                  id: "sidebar-eject-volume",
                  label: "取り出す",
                  disabled: isEjecting,
                  onSelect: () => {
                    void handleEjectVolume(targetVolume);
                  },
                },
              ]
            : []),
        ];
      }

      const canCreateFolder =
        sidebarTarget.kind === "treeFolder" ||
        (sidebarTarget.kind === "treeRoot" && sidebarTarget.path !== "/");
      const canCopyOrCut = sidebarTarget.kind === "treeFolder";
      const canRenameOrTrash = sidebarTarget.kind === "treeFolder";

      let quickAccessAction: ContextMenuItem | null = null;
      if (sidebarTarget.kind === "quickAccess") {
        if (!sidebarTarget.isAvailable) {
          if (sidebarTarget.isCustom) {
            return [
              {
                type: "action",
                id: "sidebar-remove-quick-access",
                label: "クイックアクセスから解除",
                onSelect: () => {
                  removeCustomQuickAccessById(sidebarTarget.id);
                },
              },
            ];
          }
          return [];
        }

        if (sidebarTarget.isCustom) {
          quickAccessAction = {
            type: "action",
            id: "sidebar-remove-quick-access",
            label: "クイックアクセスから解除",
            onSelect: () => {
              removeCustomQuickAccessById(sidebarTarget.id);
            },
          };
        }
      } else if (sidebarTarget.kind === "treeFolder") {
        if (!isDefaultQuickAccessPath(sidebarTarget.path)) {
          if (isCustomQuickAccessPath(sidebarTarget.path)) {
            quickAccessAction = {
              type: "action",
              id: "sidebar-remove-quick-access",
              label: "クイックアクセスから解除",
              onSelect: () => {
                removeCustomQuickAccess(sidebarTarget.path);
              },
            };
          } else {
            quickAccessAction = {
              type: "action",
              id: "sidebar-add-quick-access",
              label: "クイックアクセスに追加",
              onSelect: () => {
                addCustomQuickAccess(sidebarTarget.path);
              },
            };
          }
        }
      }

      return [
        {
          type: "action",
          id: "sidebar-open",
          label: "開く",
          onSelect: () => {
            void handleSidebarNavigate(activePane, sidebarTarget.path);
          },
        },
        {
          type: "action",
          id: "sidebar-open-in-new-tab",
          label: "新しいタブで開く",
          onSelect: () => {
            activePane.handleOpenInNewTab(sidebarTarget.path);
          },
        },
        ...(isDualPane
          ? [
              {
                type: "action" as const,
                id: "sidebar-open-in-other-pane",
                label: "もう一方のペインで開く",
                onSelect: () => {
                  void handleSidebarNavigate(otherPane, sidebarTarget.path);
                },
              },
            ]
          : []),
        {
          type: "action",
          id: "sidebar-open-in-finder",
          label: "Finder で開く",
          onSelect: () => {
            void handleOpenInFinder(sidebarTarget.path, false);
          },
        },
        {
          type: "action",
          id: "sidebar-open-in-terminal",
          label: "ターミナルで開く",
          onSelect: () => {
            void handleOpenInTerminal(sidebarTarget.path);
          },
        },
        ...(quickAccessAction !== null
          ? [
              { type: "separator" as const, id: "sep-sidebar-quick-access" },
              quickAccessAction,
            ]
          : []),
        { type: "separator", id: "sep-sidebar-1" },
        ...(canCreateFolder
          ? [
              {
                type: "action" as const,
                id: "sidebar-new-folder",
                label: "新しいフォルダ",
                onSelect: () => {
                  void handleSidebarCreateFolder(sidebarTarget);
                },
              },
            ]
          : []),
        ...(canCopyOrCut
          ? [
              { type: "separator" as const, id: "sep-sidebar-clipboard" },
              {
                type: "action" as const,
                id: "sidebar-cut",
                label: "切り取り",
                shortcut: "⌘X",
                onSelect: () => {
                  cutItems([
                    {
                      path: sidebarTarget.path,
                      name: sidebarTarget.name,
                      isDir: true,
                    },
                  ]);
                },
              },
              {
                type: "action" as const,
                id: "sidebar-copy",
                label: "コピー",
                shortcut: "⌘C",
                onSelect: () => {
                  copyItems([
                    {
                      path: sidebarTarget.path,
                      name: sidebarTarget.name,
                      isDir: true,
                    },
                  ]);
                },
              },
            ]
          : []),
        {
          type: "action",
          id: "sidebar-paste",
          label: "貼り付け",
          shortcut: canCopyOrCut ? "⌘V" : undefined,
          disabled: !hasClipboard,
          onSelect: () => {
            void pasteToDirectory(sidebarTarget.path, activePaneId);
          },
        },
        ...(canRenameOrTrash
          ? [
              { type: "separator" as const, id: "sep-sidebar-2" },
              {
                type: "action" as const,
                id: "sidebar-rename",
                label: "名前の変更",
                onSelect: () => {
                  handleSidebarStartRename(sidebarTarget);
                },
              },
              {
                type: "action" as const,
                id: "sidebar-trash",
                label: "ゴミ箱へ移動",
                danger: true,
                onSelect: () => {
                  void handleSidebarMoveToTrash(sidebarTarget);
                },
              },
            ]
          : []),
        { type: "separator", id: "sep-sidebar-3" },
        {
          type: "action",
          id: "sidebar-copy-path",
          label: "パスをコピー",
          onSelect: () => {
            void copyPathTexts([sidebarTarget.path]);
          },
        },
      ];
    }

    const menuPaneId = contextMenu.paneId;
    const menuPane = menuPaneId === "right" ? rightPane : leftPane;

    if (contextMenu.scope === "tab") {
      const otherPane = menuPaneId === "left" ? rightPane : leftPane;
      const targetIndex = menuPane.tabs.findIndex(
        (tab) => tab.id === contextMenu.target.tabId,
      );
      const targetTab = targetIndex >= 0 ? menuPane.tabs[targetIndex] : null;
      const targetPath = targetTab?.currentPath ?? contextMenu.target.path;
      const hasMultipleTabs = menuPane.tabs.length > 1;
      const hasTabsToRight =
        targetIndex >= 0 && targetIndex < menuPane.tabs.length - 1;

      return [
        {
          type: "action",
          id: "tab-duplicate",
          label: "タブを複製",
          disabled: targetPath.length === 0,
          onSelect: () => {
            menuPane.handleOpenInNewTab(targetPath);
          },
        },
        ...(isDualPane
          ? [
              {
                type: "action" as const,
                id: "tab-open-in-other-pane",
                label: "もう一方のペインで開く",
                disabled: targetPath.length === 0,
                onSelect: () => {
                  void otherPane.navigateTo(targetPath, { mode: "push" });
                },
              },
            ]
          : []),
        {
          type: "action",
          id: "tab-copy-path",
          label: "パスをコピー",
          disabled: targetPath.length === 0,
          onSelect: () => {
            void copyPathTexts([targetPath]);
          },
        },
        { type: "separator", id: "sep-tab-1" },
        {
          type: "action",
          id: "tab-close",
          label: "タブを閉じる",
          disabled: targetTab === null || !hasMultipleTabs,
          onSelect: () => {
            menuPane.closeTab(contextMenu.target.tabId);
          },
        },
        {
          type: "action",
          id: "tab-close-others",
          label: "他のタブを閉じる",
          disabled: targetTab === null || !hasMultipleTabs,
          onSelect: () => {
            menuPane.closeOtherTabs(contextMenu.target.tabId);
          },
        },
        {
          type: "action",
          id: "tab-close-right",
          label: "右側のタブを閉じる",
          disabled: !hasTabsToRight,
          onSelect: () => {
            menuPane.closeTabsToRight(contextMenu.target.tabId);
          },
        },
      ];
    }

    if (contextMenu.scope === "address") {
      return [
        {
          type: "action",
          id: "address-copy-path",
          label: "パスをコピー",
          disabled: menuPane.currentPath.length === 0,
          onSelect: () => {
            void copyPathTexts([menuPane.currentPath]);
          },
        },
        {
          type: "action",
          id: "address-paste-and-go",
          label: "貼り付けて移動",
          onSelect: () => {
            void handleAddressPasteAndGo(menuPaneId);
          },
        },
        {
          type: "action",
          id: "address-edit-path",
          label: "パスを編集",
          shortcut: "⌘L",
          onSelect: () => {
            handleAddressEditPath(menuPaneId);
          },
        },
      ];
    }

    if (contextMenu.scope === "columnHeader") {
      const headerTarget = contextMenu.target;
      if (headerTarget.kind === "filler") {
        return [
          {
            type: "action",
            id: "column-autofit-all",
            label: "すべての列を内容に合わせる",
            onSelect: () => {
              getColumnActions(menuPaneId)?.autoFitAllColumns();
            },
          },
          {
            type: "action",
            id: "column-reset-all",
            label: "すべての列を初期幅に戻す",
            onSelect: () => {
              getColumnActions(menuPaneId)?.resetAllColumnWidths();
            },
          },
        ];
      }

      return [
        {
          type: "action",
          id: "column-autofit-single",
          label: "この列を内容に合わせる",
          onSelect: () => {
            getColumnActions(menuPaneId)?.autoFitColumn(headerTarget.column);
          },
        },
        {
          type: "action",
          id: "column-autofit-all",
          label: "すべての列を内容に合わせる",
          onSelect: () => {
            getColumnActions(menuPaneId)?.autoFitAllColumns();
          },
        },
        { type: "separator", id: "sep-column-header-1" },
        {
          type: "action",
          id: "column-reset-single",
          label: "この列を初期幅に戻す",
          onSelect: () => {
            getColumnActions(menuPaneId)?.resetColumnWidth(
              headerTarget.column,
            );
          },
        },
        {
          type: "action",
          id: "column-reset-all",
          label: "すべての列を初期幅に戻す",
          onSelect: () => {
            getColumnActions(menuPaneId)?.resetAllColumnWidths();
          },
        },
      ];
    }

    if (contextMenu.target.kind === "entry") {
      const targetEntry = contextMenu.target.entry;
      const targetForOpen = menuPane.singleSelectedEntry;
      const canToggleQuickAccess =
        targetForOpen !== null &&
        targetForOpen.is_dir &&
        !isDefaultQuickAccessPath(targetForOpen.path);
      const quickAccessMenuItems: ContextMenuItem[] = canToggleQuickAccess
        ? [
            { type: "separator", id: "sep-entry-quick-access" },
            isCustomQuickAccessPath(targetForOpen.path)
              ? {
                  type: "action",
                  id: "entry-remove-quick-access",
                  label: "クイックアクセスから解除",
                  onSelect: () => {
                    removeCustomQuickAccess(targetForOpen.path);
                  },
                }
              : {
                  type: "action",
                  id: "entry-add-quick-access",
                  label: "クイックアクセスに追加",
                  onSelect: () => {
                    addCustomQuickAccess(targetForOpen.path);
                  },
                },
          ]
        : [];
      return [
        {
          type: "action",
          id: "open",
          label: "開く",
          shortcut: "Enter",
          disabled: targetForOpen === null,
          onSelect: () => {
            if (targetForOpen !== null) {
              void menuPane.handleOpenEntry(targetForOpen);
            }
          },
        },
        {
          type: "action",
          id: "quick-preview",
          label: "クイックプレビュー",
          shortcut: "Space",
          disabled: menuPane.activeSelectedEntry === null,
          onSelect: () => {
            setActivePaneId(menuPaneId);
            setIsPreviewOpen(true);
          },
        },
        ...(targetEntry.is_dir
          ? [
              {
                type: "action" as const,
                id: "open-in-new-tab",
                label: "新しいタブで開く",
                onSelect: () => {
                  menuPane.handleOpenInNewTab(targetEntry.path);
                },
              },
            ]
          : []),
        ...(targetForOpen !== null
          ? [
              targetForOpen.is_dir
                ? {
                    type: "action" as const,
                    id: "open-in-finder",
                    label: "Finder で開く",
                    onSelect: () => {
                      void handleOpenInFinder(targetForOpen.path, false);
                    },
                  }
                : {
                    type: "action" as const,
                    id: "reveal-in-finder",
                    label: "Finder で表示",
                    onSelect: () => {
                      void handleOpenInFinder(targetForOpen.path, true);
                    },
                  },
            ]
          : []),
        ...(targetForOpen !== null && targetForOpen.is_dir
          ? [
              {
                type: "action" as const,
                id: "open-in-terminal",
                label: "ターミナルで開く",
                onSelect: () => {
                  void handleOpenInTerminal(targetForOpen.path);
                },
              },
            ]
          : []),
        ...quickAccessMenuItems,
        { type: "separator", id: "sep-entry-1" },
        {
          type: "action",
          id: "cut",
          label: "切り取り",
          shortcut: "⌘X",
          disabled: menuPane.selectedEntries.length === 0,
          onSelect: () => {
            cutSelected(menuPaneId);
          },
        },
        {
          type: "action",
          id: "copy",
          label: "コピー",
          shortcut: "⌘C",
          disabled: menuPane.selectedEntries.length === 0,
          onSelect: () => {
            copySelected(menuPaneId);
          },
        },
        {
          type: "action",
          id: "paste",
          label: "貼り付け",
          shortcut: "⌘V",
          disabled: !hasClipboard,
          onSelect: () => {
            void paste(menuPaneId);
          },
        },
        { type: "separator", id: "sep-entry-2" },
        {
          type: "action",
          id: "rename",
          label: "名前の変更",
          shortcut: "F2",
          disabled: menuPane.singleSelectedEntry === null,
          onSelect: () => {
            menuPane.startRename();
          },
        },
        {
          type: "action",
          id: "trash",
          label:
            menuPane.selectedEntries.length > 1
              ? `${menuPane.selectedEntries.length} 件をゴミ箱へ移動`
              : "ゴミ箱へ移動",
          shortcut: "⌘⌫",
          disabled: menuPane.selectedEntries.length === 0,
          danger: true,
          onSelect: () => {
            void trashSelected(menuPaneId);
          },
        },
        { type: "separator", id: "sep-entry-3" },
        {
          type: "action",
          id: "copy-path",
          label: "パスをコピー",
          disabled: menuPane.selectedEntries.length === 0,
          onSelect: () => {
            void copyPaths(menuPaneId);
          },
        },
      ];
    }

    return [
      {
        type: "action",
        id: "new-folder",
        label: "新しいフォルダ",
        shortcut: "⌘⇧N",
        onSelect: () => {
          void createNewFolder(menuPaneId);
        },
      },
      {
        type: "action",
        id: "new-text-file",
        label: "新しいテキストファイル",
        onSelect: () => {
          void createNewTextFile(menuPaneId);
        },
      },
      {
        type: "action",
        id: "paste",
        label: "貼り付け",
        shortcut: "⌘V",
        disabled: !hasClipboard,
        onSelect: () => {
          void paste(menuPaneId);
        },
      },
      { type: "separator", id: "sep-empty-1" },
      {
        type: "action",
        id: "refresh",
        label: "最新の情報に更新",
        onSelect: () => {
          void menuPane.refreshDirectory();
          void refreshTreePaths([menuPane.currentPath]);
        },
      },
      {
        type: "action",
        id: "select-all",
        label: "すべて選択",
        shortcut: "⌘A",
        disabled: menuPane.visibleEntries.length === 0,
        onSelect: () => {
          menuPane.selectAll();
        },
      },
      { type: "separator", id: "sep-empty-2" },
      {
        type: "action",
        id: "open-in-finder",
        label: "Finder で開く",
        disabled: menuPane.currentPath.length === 0,
        onSelect: () => {
          void handleOpenInFinder(menuPane.currentPath, false);
        },
      },
      {
        type: "action",
        id: "open-in-terminal",
        label: "ターミナルで開く",
        disabled: menuPane.currentPath.length === 0,
        onSelect: () => {
          void handleOpenInTerminal(menuPane.currentPath);
        },
      },
    ];
  }, [
    contextMenu,
    activePane,
    activePaneId,
    isDualPane,
    leftPane,
    rightPane,
    hasPasteableClipboard,
    copyItems,
    cutItems,
    cutSelected,
    copySelected,
    pasteToDirectory,
    paste,
    trashSelected,
    copyPathTexts,
    copyPaths,
    createNewFolder,
    createNewTextFile,
    refreshTreePaths,
    handleOpenInFinder,
    handleOpenInTerminal,
    handleSidebarCreateFolder,
    handleSidebarStartRename,
    handleSidebarMoveToTrash,
    handleSidebarNavigate,
    handleAddressPasteAndGo,
    handleAddressEditPath,
    getColumnActions,
    isDefaultQuickAccessPath,
    isCustomQuickAccessPath,
    addCustomQuickAccess,
    removeCustomQuickAccess,
    removeCustomQuickAccessById,
    isVolumeEjecting,
    handleEjectVolume,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTypeAheadResetKey(event)) {
        resetTypeAhead();
      }

      if (
        conflictPrompt !== null ||
        alertDialog !== null ||
        isDragging ||
        isAnyResizing ||
        isMarqueeSelecting ||
        isExternalDragging ||
        isDraggingOut ||
        isUndoing
      ) {
        return;
      }

      const isSpaceKey = event.key === " " || event.code === "Space";

      if (isPreviewOpen) {
        if (event.isComposing) {
          return;
        }
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          (event.key === "Escape" || isSpaceKey)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            setIsPreviewOpen(false);
          }
          return;
        }
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey
        ) {
          if (event.key === "ArrowDown" || event.key === "ArrowRight") {
            event.preventDefault();
            activePane.moveSelection("down", false);
            return;
          }
          if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
            event.preventDefault();
            activePane.moveSelection("up", false);
            return;
          }
        }
        // プレビュー表示中は背面のファイル操作・タブ操作・ペイン切替を誤爆させない
        return;
      }

      if (contextMenu !== null) {
        if (event.key === "Escape") {
          event.preventDefault();
          setContextMenu(null);
        }
        return;
      }

      if (openTabListPaneId !== null) {
        if (event.key === "Escape") {
          event.preventDefault();
          setOpenTabListPaneId(null);
        }
        return;
      }

      const lowerKey = event.key.toLowerCase();

      if (
        !isAnyRenaming &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        lowerKey === "l"
      ) {
        event.preventDefault();
        setContextMenu(null);
        setFocusedSidebarFolder(null);
        activePane.focusAddressBar();
        return;
      }

      if (isTextInputElement(event.target) || isAnyRenaming) {
        return;
      }

      if (
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === "\\" ||
          event.key === "¥" ||
          event.code === "Backslash" ||
          event.code === "IntlYen")
      ) {
        event.preventDefault();
        toggleDualPane();
        return;
      }

      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "Tab"
      ) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
        activePane.selectAdjacentTab(event.shiftKey ? "prev" : "next");
        return;
      }

      if (event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey) {
        if (event.code === "Digit1" || event.key === "1") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activatePane("left");
          return;
        }
        if (event.code === "Digit2" || event.key === "2") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          if (isDualPane) {
            activatePane("right");
          }
          return;
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activePane.selectAdjacentTab("next");
          return;
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activePane.selectAdjacentTab("prev");
          return;
        }
      }

      if (event.metaKey && !event.ctrlKey && !event.altKey) {
        if (!event.shiftKey && lowerKey === "t") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activePane.handleAddTab();
          return;
        }

        if (!event.shiftKey && lowerKey === "w") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          if (activePane.activeTabId.length > 0) {
            activePane.closeTab(activePane.activeTabId);
          }
          return;
        }

        if (!event.shiftKey && lowerKey === "a") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activePane.selectAll();
          return;
        }

        if (event.shiftKey && lowerKey === "n") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          void createNewFolder(activePaneId);
          return;
        }

        if (
          event.shiftKey &&
          event.code === "Period" &&
          !event.isComposing
        ) {
          event.preventDefault();
          if (!event.repeat && externalCopyProgress === null) {
            handleToggleShowHidden();
          }
          return;
        }

        if (!event.shiftKey && event.key === "Backspace") {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          void trashSelected(activePaneId);
          return;
        }

        if (!event.shiftKey && lowerKey === "c") {
          event.preventDefault();
          if (externalCopyProgress !== null) {
            return;
          }
          if (focusedSidebarFolder !== null) {
            copyItems([
              {
                path: focusedSidebarFolder.path,
                name: focusedSidebarFolder.name,
                isDir: true,
              },
            ]);
            return;
          }
          copySelected(activePaneId);
          return;
        }

        if (!event.shiftKey && lowerKey === "x") {
          event.preventDefault();
          if (externalCopyProgress !== null) {
            return;
          }
          if (focusedSidebarFolder !== null) {
            cutItems([
              {
                path: focusedSidebarFolder.path,
                name: focusedSidebarFolder.name,
                isDir: true,
              },
            ]);
            return;
          }
          cutSelected(activePaneId);
          return;
        }

        if (!event.shiftKey && lowerKey === "v") {
          event.preventDefault();
          if (externalCopyProgress !== null) {
            return;
          }
          if (focusedSidebarFolder !== null) {
            void pasteToDirectory(focusedSidebarFolder.path, activePaneId);
            return;
          }
          void paste(activePaneId);
          return;
        }

        if (!event.shiftKey && lowerKey === "z") {
          if (event.repeat || externalCopyProgress !== null || isUndoing) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          void undoLastAction();
          return;
        }
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (
        isSpaceKey &&
        !event.shiftKey &&
        !event.isComposing &&
        activePane.activeSelectedEntry !== null
      ) {
        event.preventDefault();
        if (!event.repeat) {
          setContextMenu(null);
          setFocusedSidebarFolder(null);
          setIsPreviewOpen(true);
        }
        return;
      }

      if (
        event.key === "F2" &&
        !event.shiftKey &&
        activePane.singleSelectedEntry !== null
      ) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
        activePane.startRename();
        return;
      }

      if (event.key === "Delete" && activePane.selectedEntries.length > 0) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
        void trashSelected(activePaneId);
        return;
      }

      if (event.key === "Escape") {
        if (clipboard !== null || externalClipboard !== null) {
          event.preventDefault();
          clearClipboard();
          return;
        }
        if (
          focusedSidebarFolder !== null ||
          activePane.selectedEntries.length > 0
        ) {
          event.preventDefault();
          setFocusedSidebarFolder(null);
          activePane.clearSelection();
          return;
        }
      }

      if (event.key === "ArrowDown") {
        if (activePane.visibleEntries.length === 0) {
          return;
        }
        event.preventDefault();
        setFocusedSidebarFolder(null);
        activePane.moveSelection("down", event.shiftKey);
        return;
      }

      if (event.key === "ArrowUp") {
        if (activePane.visibleEntries.length === 0) {
          return;
        }
        event.preventDefault();
        setFocusedSidebarFolder(null);
        activePane.moveSelection("up", event.shiftKey);
        return;
      }

      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        activePane.singleSelectedEntry !== null
      ) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
        void activePane.handleOpenEntry(activePane.singleSelectedEntry);
        return;
      }

      if (
        event.key === "Backspace" &&
        !event.shiftKey &&
        activePane.parentPath !== null
      ) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
        void activePane.navigateTo(activePane.parentPath, { mode: "push" });
        return;
      }

      if (
        externalCopyProgress === null &&
        !isTextInputElement(document.activeElement) &&
        handleTypeAheadKeyDown(event)
      ) {
        event.preventDefault();
        setFocusedSidebarFolder(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    activePane,
    activePaneId,
    isDualPane,
    isAnyRenaming,
    clipboard,
    externalClipboard,
    contextMenu,
    openTabListPaneId,
    conflictPrompt,
    alertDialog,
    isPreviewOpen,
    isDragging,
    isAnyResizing,
    isMarqueeSelecting,
    isExternalDragging,
    isDraggingOut,
    isUndoing,
    externalCopyProgress,
    focusedSidebarFolder,
    toggleDualPane,
    activatePane,
    copyItems,
    cutItems,
    copySelected,
    cutSelected,
    clearClipboard,
    pasteToDirectory,
    paste,
    createNewFolder,
    trashSelected,
    undoLastAction,
    handleToggleShowHidden,
    handleTypeAheadKeyDown,
    resetTypeAhead,
  ]);

  const dualPaneToggleButton = (
    <button
      type="button"
      className={`dual-pane-toggle${isDualPane ? " active" : ""}`}
      data-prevent-pane-activate="true"
      onClick={(event) => {
        event.stopPropagation();
        toggleDualPane();
      }}
      aria-pressed={isDualPane}
      title="2画面表示を切り替え (⌘\)"
      aria-label="2画面表示を切り替え"
    >
      <svg
        className="dual-pane-toggle-icon"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        aria-hidden="true"
      >
        <rect
          x="1.5"
          y="2.5"
          width="13"
          height="11"
          rx="1.5"
          stroke="currentColor"
          strokeWidth="1.25"
        />
        <line
          x1="8"
          y1="2.5"
          x2="8"
          y2="13.5"
          stroke="currentColor"
          strokeWidth="1.25"
        />
      </svg>
      <span>2画面</span>
    </button>
  );

  const activeDropTargetKey =
    dragState?.dropTarget?.key ??
    externalDropState?.dropTarget?.key ??
    null;

  const externalDropIndicators = useMemo<{
    leftPane: ExternalDropIndicatorInfo | null;
    rightPane: ExternalDropIndicatorInfo | null;
    sidebar: ExternalDropIndicatorInfo | null;
  }>(() => {
    if (externalCopyProgress !== null && conflictPrompt === null) {
      const copyingInfo: ExternalDropIndicatorInfo = {
        status: "copying",
        count: externalCopyProgress.count,
      };
      if (externalCopyProgress.placement === "right" && isDualPane) {
        return { leftPane: null, rightPane: copyingInfo, sidebar: null };
      }
      if (externalCopyProgress.placement === "left") {
        return { leftPane: copyingInfo, rightPane: null, sidebar: null };
      }
      if (externalCopyProgress.placement === "sidebar") {
        return { leftPane: null, rightPane: null, sidebar: copyingInfo };
      }
    }

    const dropTarget = externalDropState?.dropTarget ?? null;
    const count = externalDropState?.paths.length ?? 0;
    if (dropTarget === null || count === 0) {
      return { leftPane: null, rightPane: null, sidebar: null };
    }

    const info: ExternalDropIndicatorInfo = {
      status: "hover",
      label: resolveDropTargetLabel(dropTarget, homePath),
      count,
    };

    if (dropTarget.kind === "folderRow" || dropTarget.kind === "paneArea") {
      if (dropTarget.paneId === "right" && isDualPane) {
        return { leftPane: null, rightPane: info, sidebar: null };
      }
      return { leftPane: info, rightPane: null, sidebar: null };
    }

    return { leftPane: null, rightPane: null, sidebar: info };
  }, [
    externalCopyProgress,
    conflictPrompt,
    externalDropState,
    homePath,
    isDualPane,
  ]);

  const isDragCopyTarget =
    dragState !== null &&
    dragState.dropTarget !== null &&
    dragState.mode === "copy";
  const isDragInvalidTarget =
    dragState !== null && dragState.dropTarget === null;

  const appClassName = [
    "explorer-app",
    isAnyResizing ? "is-resizing" : "",
    isDragging ? "is-dragging" : "",
    isDragCopyTarget ? "is-dragging-copy" : "",
    isDragInvalidTarget ? "is-dragging-invalid" : "",
    isMarqueeSelecting ? "is-marquee-selecting" : "",
    isMarqueeHoverSuppressed ? "is-marquee-hover-suppressed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={appClassName}
      onMouseDownCapture={(event) => {
        const targetElement =
          event.target instanceof Element
            ? event.target
            : event.target instanceof Node
              ? event.target.parentElement
              : null;
        if (
          targetElement !== null &&
          targetElement.closest(".sidebar, .context-menu") !== null
        ) {
          return;
        }
        clearSidebarFolderFocus();
      }}
    >
      <div className="explorer-body">
        <Sidebar
          width={sidebarWidth}
          quickAccess={quickAccessItems}
          volumes={volumes}
          ejectingVolumePaths={ejectingVolumePaths}
          roots={roots}
          currentPath={activePane.currentPath}
          expandedPaths={expandedPaths}
          childrenMap={childrenMap}
          loadingPaths={loadingPaths}
          contextTarget={
            contextMenu?.scope === "sidebar" ? contextMenu.target : null
          }
          focusedFolder={focusedSidebarFolder}
          renamingTarget={sidebarRenameTarget}
          cutPaths={cutPaths}
          activeDropTargetKey={activeDropTargetKey}
          externalDropIndicator={externalDropIndicators.sidebar}
          onNavigate={(path) => {
            void handleSidebarNavigate(activePane, path);
          }}
          onFocusFolder={setFocusedSidebarFolder}
          onClearFolderFocus={clearSidebarFolderFocus}
          onEjectVolume={(volume) => {
            void handleEjectVolume(volume);
          }}
          onToggleExpand={toggleExpand}
          onItemContextMenu={handleSidebarContextMenu}
          onRenameCommit={handleSidebarRenameCommit}
          onRenameCancel={handleSidebarRenameCancel}
        />

        <div
          className={[
            "sidebar-divider",
            isSidebarResizing ? "resizing" : "",
            isSidebarResizeDisabled ? "disabled" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          role="separator"
          aria-orientation="vertical"
          aria-label="左サイドバーの幅を調整"
          aria-valuemin={minSidebarWidth}
          aria-valuemax={maxSidebarWidth}
          aria-valuenow={sidebarWidth}
          title="ドラッグで幅を調整 / ダブルクリックで初期幅にリセット"
          onPointerDown={handleSidebarResizePointerDown}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (isSidebarResizeDisabled) {
              return;
            }
            resetSidebarWidth();
          }}
          onContextMenu={(event) => event.preventDefault()}
        />

        <div className="pane-workspace">
          {error !== null && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="error-close"
                onClick={() => setError(null)}
                aria-label="エラーを閉じる"
              >
                ✕
              </button>
            </div>
          )}

          <div ref={paneContainerRef} className="pane-container">
            <FilePane
              paneId="left"
              pane={leftPane}
              homePath={homePath}
              isActive={!isDualPane || activePaneId === "left"}
              isDualPane={isDualPane}
              flexRatio={splitRatio}
              cutPaths={cutPaths}
              activeDropTargetKey={activeDropTargetKey}
              externalDropIndicator={externalDropIndicators.leftPane}
              contextTabId={
                contextMenu?.scope === "tab" && contextMenu.paneId === "left"
                  ? contextMenu.target.tabId
                  : null
              }
              springLoadTabId={
                springLoadTab?.paneId === "left" ? springLoadTab.tabId : null
              }
              isAddressContextTarget={
                contextMenu?.scope === "address" &&
                contextMenu.paneId === "left"
              }
              isTabListOpen={openTabListPaneId === "left"}
              isColumnResizeDisabled={isColumnResizeDisabled}
              isCreateFolderDisabled={isWatcherDeferred}
              focusScrollSeq={typeAheadScrollSeq.left}
              marqueeRect={
                marqueeVisual?.paneId === "left" ? marqueeVisual.rect : null
              }
              contextHeaderTarget={
                contextMenu?.scope === "columnHeader" &&
                contextMenu.paneId === "left"
                  ? contextMenu.target
                  : null
              }
              columnActionsRef={leftColumnActionsRef}
              trailingTabAction={!isDualPane ? dualPaneToggleButton : undefined}
              onActivate={activatePane}
              onToggleTabList={handleToggleTabList}
              onCloseTabList={handleCloseTabList}
              onColumnResizeChange={handleColumnResizeChange}
              onColumnHeaderContextMenu={handleColumnHeaderContextMenu}
              onTabContextMenu={handleTabContextMenu}
              onAddressContextMenu={handleAddressContextMenu}
              onAddressNavigate={(paneId, path) => {
                void handleAddressNavigate(paneId, path);
              }}
              onToolbarCreateNewFolder={handleToolbarCreateNewFolder}
              onRowPointerDown={handleFileRowPointerDown}
              onRowClickForRename={handleClickRenameClick}
              onListPointerDown={handleListPointerDown}
              onRenameCommit={(paneId, targetPath, newName) => {
                void commitRename(paneId, targetPath, newName);
              }}
              onRowContextMenu={handleRowContextMenu}
              onEmptyContextMenu={handleEmptyContextMenu}
              onCellHoverStart={handleCellMouseEnter}
              onCellHoverEnd={handleCellMouseLeave}
            />

            {isDualPane && (
              <>
                <div
                  className={`pane-divider${isResizing ? " resizing" : ""}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="左右ペインの幅を調整"
                  aria-valuemin={MIN_SPLIT_RATIO}
                  aria-valuemax={MAX_SPLIT_RATIO}
                  aria-valuenow={Math.round(splitRatio)}
                  title="ドラッグで幅を調整 / ダブルクリックで 50:50 にリセット"
                  onMouseDown={(event) => {
                    if (
                      event.button !== 0 ||
                      isOverlayBlocked ||
                      contextMenu !== null ||
                      openTabListPaneId !== null
                    ) {
                      return;
                    }
                    event.preventDefault();
                    setIsResizing(true);
                  }}
                  onDoubleClick={() => {
                    if (
                      isOverlayBlocked ||
                      contextMenu !== null ||
                      openTabListPaneId !== null
                    ) {
                      return;
                    }
                    setSplitRatio(50);
                  }}
                />

                <FilePane
                  paneId="right"
                  pane={rightPane}
                  homePath={homePath}
                  isActive={activePaneId === "right"}
                  isDualPane={isDualPane}
                  flexRatio={100 - splitRatio}
                  cutPaths={cutPaths}
                  activeDropTargetKey={activeDropTargetKey}
                  externalDropIndicator={externalDropIndicators.rightPane}
                  contextTabId={
                    contextMenu?.scope === "tab" &&
                    contextMenu.paneId === "right"
                      ? contextMenu.target.tabId
                      : null
                  }
                  springLoadTabId={
                    springLoadTab?.paneId === "right"
                      ? springLoadTab.tabId
                      : null
                  }
                  isAddressContextTarget={
                    contextMenu?.scope === "address" &&
                    contextMenu.paneId === "right"
                  }
                  isTabListOpen={openTabListPaneId === "right"}
                  isColumnResizeDisabled={isColumnResizeDisabled}
                  isCreateFolderDisabled={isWatcherDeferred}
                  focusScrollSeq={typeAheadScrollSeq.right}
                  marqueeRect={
                    marqueeVisual?.paneId === "right" ? marqueeVisual.rect : null
                  }
                  contextHeaderTarget={
                    contextMenu?.scope === "columnHeader" &&
                    contextMenu.paneId === "right"
                      ? contextMenu.target
                      : null
                  }
                  columnActionsRef={rightColumnActionsRef}
                  trailingTabAction={dualPaneToggleButton}
                  onActivate={activatePane}
                  onToggleTabList={handleToggleTabList}
                  onCloseTabList={handleCloseTabList}
                  onColumnResizeChange={handleColumnResizeChange}
                  onColumnHeaderContextMenu={handleColumnHeaderContextMenu}
                  onTabContextMenu={handleTabContextMenu}
                  onAddressContextMenu={handleAddressContextMenu}
                  onAddressNavigate={(paneId, path) => {
                    void handleAddressNavigate(paneId, path);
                  }}
                  onToolbarCreateNewFolder={handleToolbarCreateNewFolder}
                  onRowPointerDown={handleFileRowPointerDown}
                  onRowClickForRename={handleClickRenameClick}
                  onListPointerDown={handleListPointerDown}
                  onRenameCommit={(paneId, targetPath, newName) => {
                    void commitRename(paneId, targetPath, newName);
                  }}
                  onRowContextMenu={handleRowContextMenu}
                  onEmptyContextMenu={handleEmptyContextMenu}
                  onCellHoverStart={handleCellMouseEnter}
                  onCellHoverEnd={handleCellMouseLeave}
                />
              </>
            )}
          </div>
        </div>
      </div>

      <StatusBar
        totalCount={activePane.visibleEntries.length}
        selectedEntries={activePane.selectedEntries}
        clipboard={clipboard}
        externalClipboard={externalClipboard}
        showHidden={showHidden}
        isToggleHiddenDisabled={isToggleHiddenDisabled}
        onToggleShowHidden={handleToggleShowHidden}
      />

      {dragState !== null && <DragGhost dragState={dragState} />}

      {cellTooltip !== null && <CellTooltip tooltip={cellTooltip} />}

      {contextMenu !== null && contextMenuItems.length > 0 && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      )}

      {previewEntry !== null && (
        <QuickPreviewModal
          entry={previewEntry}
          currentIndex={previewIndex}
          totalCount={activePane.visibleEntries.length}
          canMovePrev={previewIndex > 0}
          canMoveNext={
            previewIndex >= 0 &&
            previewIndex < activePane.visibleEntries.length - 1
          }
          onClose={() => setIsPreviewOpen(false)}
          onMovePrev={() => activePane.moveSelection("up", false)}
          onMoveNext={() => activePane.moveSelection("down", false)}
          onOpenWithDefaultApp={(targetEntry) => {
            void handleOpenWithDefaultApp(targetEntry);
          }}
        />
      )}

      {conflictPrompt !== null && (
        <ConflictDialog prompt={conflictPrompt} onResolve={resolveConflict} />
      )}

      {alertDialog !== null && (
        <AlertDialog
          dialog={alertDialog}
          onClose={() => setAlertDialog(null)}
        />
      )}

      <Toast toast={toast} />
    </div>
  );
}

export default App;

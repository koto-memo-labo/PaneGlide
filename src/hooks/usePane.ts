import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSelection } from "./useSelection";
import { useTabs } from "./useTabs";
import {
  DirectoryListing,
  FileEntry,
  SortConfig,
  SortField,
} from "../types/file";
import {
  BeforeNavigateContext,
  PaneController,
  PaneSnapshot,
} from "../types/pane";
import { NavigateOption, NavigateResult } from "../types/tab";
import { sortEntries } from "../utils/format";
import {
  isMissingDirectoryError,
  resolveFallbackParentListing,
} from "../utils/directory";
import { isAppBundle } from "../utils/fileIcon";
import { isSameOrDescendantPath } from "../utils/path";

interface UsePaneOptions {
  initialLoading?: boolean;
  homePath: string;
  showHidden: boolean;
  onError: (message: string | null) => void;
  onBeforeNavigate?: (context?: BeforeNavigateContext) => void;
  onDirectoryMissing?: (missingPath: string, fallbackPath: string) => void;
}

/** 1ペイン分のタブ・一覧・選択・インラインリネーム状態を管理するフック */
export function usePane({
  initialLoading = false,
  homePath,
  showHidden,
  onError,
  onBeforeNavigate,
  onDirectoryMissing,
}: UsePaneOptions): PaneController {
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [sort, setSort] = useState<SortConfig>({
    field: "name",
    direction: "asc",
  });
  const [loading, setLoading] = useState(initialLoading);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [addressResetSeq, setAddressResetSeq] = useState(0);

  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const skipActiveTabLoadIdRef = useRef<string | null>(null);
  const parentPathRef = useRef<string | null>(parentPath);
  parentPathRef.current = parentPath;
  const entriesRef = useRef<FileEntry[]>(entries);
  entriesRef.current = entries;
  const sortRef = useRef<SortConfig>(sort);
  sortRef.current = sort;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const homePathRef = useRef(homePath);
  homePathRef.current = homePath;
  const prevShowHiddenRef = useRef(showHidden);
  const onDirectoryMissingRef = useRef(onDirectoryMissing);
  onDirectoryMissingRef.current = onDirectoryMissing;

  const {
    tabs,
    activeTabId,
    activeTab,
    canGoBack,
    canGoForward,
    initializeTabs,
    resetTabs,
    getTabsSnapshot,
    replaceTabsState,
    openNewTab,
    selectTab,
    selectAdjacentTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    updateTabNavigation,
    syncTabPath,
    updateTabsForRenamedPath,
    evacuateTabsForTrashedPath,
  } = useTabs();

  const currentPath = activeTab?.currentPath ?? "";
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const activeTabPathRef = useRef(currentPath);
  activeTabPathRef.current = currentPath;

  const visibleEntries = useMemo(() => {
    const filtered = showHidden
      ? entries
      : entries.filter((entry) => !entry.is_hidden);
    return sortEntries(filtered, sort);
  }, [entries, showHidden, sort]);

  const {
    selectedPathSet,
    selectedEntries,
    singleSelectedEntry,
    focusedPath,
    clearSelection,
    selectSingle,
    selectMultiple,
    selectAll,
    getSelectionSnapshot,
    applyMarqueeSelection,
    restoreSelectionSnapshot,
    handleRowClick,
    handleRowContextMenuSelect,
    moveSelection,
    reconcileWithEntries,
  } = useSelection(visibleEntries);

  const activeSelectedEntry = useMemo(() => {
    if (selectedEntries.length === 0) {
      return null;
    }
    if (focusedPath !== null) {
      const focused = selectedEntries.find(
        (entry) => entry.path === focusedPath,
      );
      if (focused !== undefined) {
        return focused;
      }
    }
    return selectedEntries[0];
  }, [selectedEntries, focusedPath]);

  const cancelRename = useCallback(() => {
    setRenamingPath(null);
  }, []);

  const startRename = useCallback(() => {
    if (selectedEntries.length !== 1) {
      return;
    }
    onError(null);
    setRenamingPath(selectedEntries[0].path);
  }, [selectedEntries, onError]);

  const startRenamePath = useCallback((path: string) => {
    setRenamingPath(path);
  }, []);

  useEffect(() => {
    setRenamingPath(null);
  }, [currentPath]);

  useEffect(() => {
    const wasShowingHidden = prevShowHiddenRef.current;
    prevShowHiddenRef.current = showHidden;
    if (wasShowingHidden && !showHidden) {
      const validPaths = new Set(visibleEntries.map((entry) => entry.path));
      reconcileWithEntries(validPaths);
    }
  }, [showHidden, visibleEntries, reconcileWithEntries]);

  const refreshDirectory = useCallback(
    async (nextSelectedPaths?: string[]) => {
      const capturedTabId = activeTabIdRef.current;
      const capturedPath = activeTabPathRef.current;
      const capturedSeq = requestSeqRef.current;
      if (capturedPath.length === 0 || capturedTabId.length === 0) {
        return;
      }

      try {
        const listing = await invoke<DirectoryListing>("list_directory", {
          path: capturedPath,
        });
        if (
          requestSeqRef.current !== capturedSeq ||
          activeTabIdRef.current !== capturedTabId ||
          activeTabPathRef.current !== capturedPath
        ) {
          return;
        }

        setParentPath(listing.parent_path);
        setEntries(listing.entries);
        syncTabPath(capturedTabId, listing.current_path);

        const validPaths = new Set(
          (showHidden
            ? listing.entries
            : listing.entries.filter((entry) => !entry.is_hidden)
          ).map((entry) => entry.path),
        );

        if (nextSelectedPaths !== undefined) {
          selectMultiple(
            nextSelectedPaths.filter((itemPath) => validPaths.has(itemPath)),
          );
        } else {
          reconcileWithEntries(validPaths);
        }
      } catch (err) {
        if (
          requestSeqRef.current !== capturedSeq ||
          activeTabIdRef.current !== capturedTabId ||
          activeTabPathRef.current !== capturedPath
        ) {
          return;
        }
        if (isMissingDirectoryError(err)) {
          const fallbackListing = await resolveFallbackParentListing(
            capturedPath,
            homePathRef.current,
          );
          if (
            requestSeqRef.current !== capturedSeq ||
            activeTabIdRef.current !== capturedTabId ||
            activeTabPathRef.current !== capturedPath
          ) {
            return;
          }
          if (fallbackListing !== null) {
            const result = evacuateTabsForTrashedPath(
              capturedPath,
              fallbackListing.current_path,
            );
            if (result.activePathChanged) {
              activeTabPathRef.current = result.nextActivePath;
              setAddressResetSeq((prev) => prev + 1);
            }
            setParentPath(fallbackListing.parent_path);
            setEntries(fallbackListing.entries);
            clearSelection();
            setRenamingPath(null);
            onError(null);
            onDirectoryMissingRef.current?.(
              capturedPath,
              fallbackListing.current_path,
            );
            return;
          }
        }
        onError(String(err));
      }
    },
    [
      showHidden,
      selectMultiple,
      reconcileWithEntries,
      syncTabPath,
      evacuateTabsForTrashedPath,
      clearSelection,
      onError,
    ],
  );

  const syncRenamedPath = useCallback(
    (oldPath: string, newPath: string) => {
      const result = updateTabsForRenamedPath(oldPath, newPath);
      if (result.activePathChanged) {
        activeTabPathRef.current = result.nextActivePath;
        setAddressResetSeq((prev) => prev + 1);
      }
      setRenamingPath((prev) =>
        prev !== null && isSameOrDescendantPath(oldPath, prev) ? null : prev,
      );
    },
    [updateTabsForRenamedPath],
  );

  const evacuateTrashedPath = useCallback(
    (trashedPath: string, fallbackPath: string): boolean => {
      const result = evacuateTabsForTrashedPath(trashedPath, fallbackPath);
      if (result.activePathChanged) {
        activeTabPathRef.current = result.nextActivePath;
        clearSelection();
        setRenamingPath(null);
        setAddressResetSeq((prev) => prev + 1);
      } else {
        setRenamingPath((prev) =>
          prev !== null && isSameOrDescendantPath(trashedPath, prev)
            ? null
            : prev,
        );
      }
      return result.activePathChanged;
    },
    [evacuateTabsForTrashedPath, clearSelection],
  );

  const navigateTo = useCallback(
    async (
      path: string,
      option: NavigateOption = { mode: "push" },
    ): Promise<NavigateResult> => {
      const targetTabId = activeTabIdRef.current;
      if (targetTabId.length === 0) {
        return { status: "cancelled" };
      }

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      skipActiveTabLoadIdRef.current = null;
      setLoading(true);
      onError(null);
      onBeforeNavigate?.({ kind: "navigate" });
      cancelRename();

      try {
        const listing = await invoke<DirectoryListing>("list_directory", {
          path,
        });
        if (seq !== requestSeqRef.current) {
          return { status: "cancelled" };
        }

        setParentPath(listing.parent_path);
        setEntries(listing.entries);
        clearSelection();
        updateTabNavigation(targetTabId, listing.current_path, option);
        setAddressResetSeq((prev) => prev + 1);
        return { status: "succeeded" };
      } catch (err) {
        if (seq !== requestSeqRef.current) {
          return { status: "cancelled" };
        }
        const message = String(err);
        if (!option.suppressError) {
          onError(message);
        }
        return { status: "failed", error: message };
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [cancelRename, clearSelection, updateTabNavigation, onError, onBeforeNavigate],
  );

  useEffect(() => {
    if (activeTabId.length === 0) {
      return;
    }

    if (skipActiveTabLoadIdRef.current === activeTabId) {
      return;
    }
    skipActiveTabLoadIdRef.current = null;

    const targetPath = activeTabPathRef.current;
    if (targetPath.length === 0) {
      return;
    }

    clearSelection();
    cancelRename();
    onBeforeNavigate?.({ kind: "tabSwitch", tabId: activeTabId });
    onError(null);

    if (document.activeElement === addressInputRef.current) {
      addressInputRef.current?.blur();
    }

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setEntries([]);
    setParentPath(null);

    const loadActiveTab = async () => {
      try {
        const listing = await invoke<DirectoryListing>("list_directory", {
          path: targetPath,
        });
        if (seq !== requestSeqRef.current) {
          return;
        }
        setParentPath(listing.parent_path);
        setEntries(listing.entries);
        syncTabPath(activeTabId, listing.current_path);
      } catch (err) {
        if (seq !== requestSeqRef.current) {
          return;
        }
        if (isMissingDirectoryError(err)) {
          const fallbackListing = await resolveFallbackParentListing(
            targetPath,
            homePathRef.current,
          );
          if (seq !== requestSeqRef.current) {
            return;
          }
          if (fallbackListing !== null) {
            const result = evacuateTabsForTrashedPath(
              targetPath,
              fallbackListing.current_path,
            );
            if (result.activePathChanged) {
              activeTabPathRef.current = result.nextActivePath;
              setAddressResetSeq((prev) => prev + 1);
            }
            setParentPath(fallbackListing.parent_path);
            setEntries(fallbackListing.entries);
            onError(null);
            onDirectoryMissingRef.current?.(
              targetPath,
              fallbackListing.current_path,
            );
            return;
          }
        }
        onError(String(err));
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    };

    void loadActiveTab();

    return () => {
      requestSeqRef.current += 1;
    };
  }, [
    activeTabId,
    clearSelection,
    cancelRename,
    syncTabPath,
    evacuateTabsForTrashedPath,
    onError,
    onBeforeNavigate,
  ]);

  const initialize = useCallback(
    (initialPath: string) => {
      skipActiveTabLoadIdRef.current = null;
      initializeTabs(initialPath);
    },
    [initializeTabs],
  );

  const reset = useCallback(() => {
    requestSeqRef.current += 1;
    skipActiveTabLoadIdRef.current = null;
    resetTabs();
    activeTabIdRef.current = "";
    activeTabPathRef.current = "";
    parentPathRef.current = null;
    entriesRef.current = [];
    loadingRef.current = false;
    setParentPath(null);
    setEntries([]);
    setLoading(false);
    setRenamingPath(null);
    clearSelection();
  }, [resetTabs, clearSelection]);

  const getPaneSnapshot = useCallback((): PaneSnapshot => {
    const tabsSnapshot = getTabsSnapshot();
    return {
      tabs: tabsSnapshot.tabs,
      activeTabId: tabsSnapshot.activeTabId,
      parentPath: parentPathRef.current,
      entries: [...entriesRef.current],
      sort: { ...sortRef.current },
      selection: getSelectionSnapshot(),
      loading: loadingRef.current,
    };
  }, [getTabsSnapshot, getSelectionSnapshot]);

  const adoptPaneSnapshot = useCallback(
    (snapshot: PaneSnapshot) => {
      requestSeqRef.current += 1;

      const { activeTabId: nextActiveTabId, activePath: nextActivePath } =
        replaceTabsState(snapshot.tabs, snapshot.activeTabId);

      activeTabIdRef.current = nextActiveTabId;
      activeTabPathRef.current = nextActivePath;

      const nextEntries = [...snapshot.entries];
      const nextSort: SortConfig = { ...snapshot.sort };

      parentPathRef.current = snapshot.parentPath;
      entriesRef.current = nextEntries;
      sortRef.current = nextSort;
      loadingRef.current = snapshot.loading;

      setParentPath(snapshot.parentPath);
      setEntries(nextEntries);
      setSort(nextSort);
      setLoading(snapshot.loading);
      setRenamingPath(null);
      onError(null);

      if (document.activeElement === addressInputRef.current) {
        addressInputRef.current?.blur();
      }
      setAddressResetSeq((prev) => prev + 1);

      if (!snapshot.loading && nextActiveTabId.length > 0) {
        skipActiveTabLoadIdRef.current = nextActiveTabId;
        restoreSelectionSnapshot(snapshot.selection);
      } else {
        skipActiveTabLoadIdRef.current = null;
        clearSelection();
      }
    },
    [replaceTabsState, restoreSelectionSnapshot, clearSelection, onError],
  );

  const canGoUp = parentPath !== null;

  const handleBack = useCallback(() => {
    if (!canGoBack || activeTab === null) {
      return;
    }
    const targetIndex = activeTab.historyIndex - 1;
    void navigateTo(activeTab.history[targetIndex], {
      mode: "history",
      targetIndex,
    });
  }, [canGoBack, activeTab, navigateTo]);

  const handleForward = useCallback(() => {
    if (!canGoForward || activeTab === null) {
      return;
    }
    const targetIndex = activeTab.historyIndex + 1;
    void navigateTo(activeTab.history[targetIndex], {
      mode: "history",
      targetIndex,
    });
  }, [canGoForward, activeTab, navigateTo]);

  const handleUp = useCallback(() => {
    if (parentPath === null) {
      return;
    }
    void navigateTo(parentPath, { mode: "push" });
  }, [parentPath, navigateTo]);

  const handleAddTab = useCallback(() => {
    if (currentPath.length === 0) {
      return;
    }
    openNewTab(currentPath);
  }, [currentPath, openNewTab]);

  const handleOpenInNewTab = useCallback(
    (path: string) => {
      openNewTab(path);
    },
    [openNewTab],
  );

  const handleOpenEntry = useCallback(
    async (entry: FileEntry) => {
      if (entry.is_dir && !isAppBundle(entry.name, entry.is_dir)) {
        await navigateTo(entry.path, { mode: "push" });
        return;
      }

      onError(null);
      try {
        await invoke("open_file", { path: entry.path });
      } catch (err) {
        onError(String(err));
      }
    },
    [navigateTo, onError],
  );

  const handleSortChange = useCallback((field: SortField) => {
    setSort((prev) => {
      if (prev.field === field) {
        return {
          field,
          direction: prev.direction === "asc" ? "desc" : "asc",
        };
      }
      return { field, direction: "asc" };
    });
  }, []);

  const focusAddressBar = useCallback(() => {
    cancelRename();
    addressInputRef.current?.focus();
    addressInputRef.current?.select();
  }, [cancelRename]);

  const resetAddressInput = useCallback(() => {
    addressInputRef.current?.blur();
    setAddressResetSeq((prev) => prev + 1);
  }, []);

  return {
    tabs,
    activeTabId,
    activeTab,
    currentPath,
    parentPath,
    visibleEntries,
    selectedPathSet,
    selectedEntries,
    singleSelectedEntry,
    activeSelectedEntry,
    focusedPath,
    renamingPath,
    sort,
    loading,
    canGoBack,
    canGoForward,
    canGoUp,
    addressInputRef,
    addressResetSeq,
    initialize,
    reset,
    getPaneSnapshot,
    adoptPaneSnapshot,
    navigateTo,
    resetAddressInput,
    refreshDirectory,
    syncRenamedPath,
    evacuateTrashedPath,
    handleBack,
    handleForward,
    handleUp,
    selectTab,
    selectAdjacentTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    handleAddTab,
    handleOpenInNewTab,
    handleOpenEntry,
    handleSortChange,
    clearSelection,
    selectSingle,
    selectMultiple,
    selectAll,
    getSelectionSnapshot,
    applyMarqueeSelection,
    restoreSelectionSnapshot,
    handleRowClick,
    handleRowContextMenuSelect,
    moveSelection,
    startRename,
    startRenamePath,
    cancelRename,
    focusAddressBar,
  };
}

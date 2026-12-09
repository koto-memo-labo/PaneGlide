import { useCallback, useMemo, useRef, useState } from "react";
import { NavigateOption, TabItem } from "../types/tab";
import {
  isSameOrDescendantPath,
  normalizePath,
  replacePathPrefix,
} from "../utils/path";

/** タブ一覧・アクティブタブ・各タブの履歴状態を管理するフック */
export function useTabs() {
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState("");

  const tabsRef = useRef<TabItem[]>(tabs);
  tabsRef.current = tabs;

  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  const nextIdRef = useRef(1);

  const createTabId = useCallback((): string => {
    const id = `tab-${nextIdRef.current}`;
    nextIdRef.current += 1;
    return id;
  }, []);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );

  const canGoBack = activeTab !== null && activeTab.historyIndex > 0;
  const canGoForward =
    activeTab !== null &&
    activeTab.historyIndex >= 0 &&
    activeTab.historyIndex < activeTab.history.length - 1;

  const initializeTabs = useCallback(
    (initialPath: string): string => {
      const id = createTabId();
      const initialTab: TabItem = {
        id,
        currentPath: initialPath,
        history: [initialPath],
        historyIndex: 0,
      };
      tabsRef.current = [initialTab];
      activeTabIdRef.current = id;
      setTabs([initialTab]);
      setActiveTabId(id);
      return id;
    },
    [createTabId],
  );

  const resetTabs = useCallback(() => {
    tabsRef.current = [];
    activeTabIdRef.current = "";
    setTabs([]);
    setActiveTabId("");
  }, []);

  const getTabsSnapshot = useCallback((): {
    tabs: TabItem[];
    activeTabId: string;
  } => {
    return {
      tabs: tabsRef.current.map((tab) => ({
        ...tab,
        history: [...tab.history],
      })),
      activeTabId: activeTabIdRef.current,
    };
  }, []);

  const replaceTabsState = useCallback(
    (
      sourceTabs: TabItem[],
      sourceActiveTabId: string,
    ): { activeTabId: string; activePath: string } => {
      if (sourceTabs.length === 0) {
        tabsRef.current = [];
        activeTabIdRef.current = "";
        setTabs([]);
        setActiveTabId("");
        return { activeTabId: "", activePath: "" };
      }

      let nextActiveTabId = "";
      let nextActivePath = "";
      const nextTabs: TabItem[] = sourceTabs.map((tab) => {
        const nextId = createTabId();
        const clonedTab: TabItem = {
          id: nextId,
          currentPath: tab.currentPath,
          history: [...tab.history],
          historyIndex: tab.historyIndex,
        };
        if (tab.id === sourceActiveTabId) {
          nextActiveTabId = nextId;
          nextActivePath = clonedTab.currentPath;
        }
        return clonedTab;
      });

      if (nextActiveTabId.length === 0) {
        nextActiveTabId = nextTabs[0].id;
        nextActivePath = nextTabs[0].currentPath;
      }

      tabsRef.current = nextTabs;
      activeTabIdRef.current = nextActiveTabId;
      setTabs(nextTabs);
      setActiveTabId(nextActiveTabId);
      return { activeTabId: nextActiveTabId, activePath: nextActivePath };
    },
    [createTabId],
  );

  const openNewTab = useCallback(
    (path: string): string | null => {
      if (path.length === 0) {
        return null;
      }
      const id = createTabId();
      const newTab: TabItem = {
        id,
        currentPath: path,
        history: [path],
        historyIndex: 0,
      };
      const nextTabs = [...tabsRef.current, newTab];
      tabsRef.current = nextTabs;
      activeTabIdRef.current = id;
      setTabs(nextTabs);
      setActiveTabId(id);
      return id;
    },
    [createTabId],
  );

  const selectTab = useCallback((tabId: string) => {
    if (!tabsRef.current.some((tab) => tab.id === tabId)) {
      return;
    }
    if (activeTabIdRef.current === tabId) {
      return;
    }
    activeTabIdRef.current = tabId;
    setActiveTabId(tabId);
  }, []);

  const selectAdjacentTab = useCallback((direction: "next" | "prev") => {
    const currentTabs = tabsRef.current;
    if (currentTabs.length <= 1) {
      return;
    }
    const currentIndex = currentTabs.findIndex(
      (tab) => tab.id === activeTabIdRef.current,
    );
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const offset = direction === "next" ? 1 : -1;
    const targetIndex =
      (baseIndex + offset + currentTabs.length) % currentTabs.length;
    const nextId = currentTabs[targetIndex].id;
    activeTabIdRef.current = nextId;
    setActiveTabId(nextId);
  }, []);

  const closeTab = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    if (currentTabs.length <= 1) {
      return;
    }

    const closedIndex = currentTabs.findIndex((tab) => tab.id === tabId);
    if (closedIndex < 0) {
      return;
    }

    const nextTabs = currentTabs.filter((tab) => tab.id !== tabId);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    if (activeTabIdRef.current === tabId) {
      const nextActiveIndex = Math.min(closedIndex, nextTabs.length - 1);
      const nextActiveId = nextTabs[nextActiveIndex].id;
      activeTabIdRef.current = nextActiveId;
      setActiveTabId(nextActiveId);
    }
  }, []);

  const closeOtherTabs = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    if (currentTabs.length <= 1) {
      return;
    }

    const targetTab = currentTabs.find((tab) => tab.id === tabId);
    if (targetTab === undefined) {
      return;
    }

    const nextTabs = [targetTab];
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    if (activeTabIdRef.current !== tabId) {
      activeTabIdRef.current = tabId;
      setActiveTabId(tabId);
    }
  }, []);

  const closeTabsToRight = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    if (currentTabs.length <= 1) {
      return;
    }

    const targetIndex = currentTabs.findIndex((tab) => tab.id === tabId);
    if (targetIndex < 0 || targetIndex >= currentTabs.length - 1) {
      return;
    }

    const nextTabs = currentTabs.slice(0, targetIndex + 1);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    const activeStillExists = nextTabs.some(
      (tab) => tab.id === activeTabIdRef.current,
    );
    if (!activeStillExists) {
      activeTabIdRef.current = tabId;
      setActiveTabId(tabId);
    }
  }, []);

  const updateTabNavigation = useCallback(
    (tabId: string, resolvedPath: string, option: NavigateOption) => {
      const nextTabs = tabsRef.current.map((tab) => {
        if (tab.id !== tabId) {
          return tab;
        }

        if (option.mode === "replace") {
          return {
            ...tab,
            currentPath: resolvedPath,
            history: [resolvedPath],
            historyIndex: 0,
          };
        }

        if (option.mode === "history") {
          if (tab.history.length === 0) {
            return {
              ...tab,
              currentPath: resolvedPath,
              history: [resolvedPath],
              historyIndex: 0,
            };
          }
          const clampedIndex = Math.min(
            Math.max(0, option.targetIndex),
            tab.history.length - 1,
          );
          const nextHistory = [...tab.history];
          nextHistory[clampedIndex] = resolvedPath;
          return {
            ...tab,
            currentPath: resolvedPath,
            history: nextHistory,
            historyIndex: clampedIndex,
          };
        }

        if (
          tab.historyIndex >= 0 &&
          tab.history[tab.historyIndex] === resolvedPath
        ) {
          return {
            ...tab,
            currentPath: resolvedPath,
          };
        }

        const nextHistory = [
          ...tab.history.slice(0, tab.historyIndex + 1),
          resolvedPath,
        ];
        return {
          ...tab,
          currentPath: resolvedPath,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
        };
      });

      tabsRef.current = nextTabs;
      setTabs(nextTabs);
    },
    [],
  );

  const syncTabPath = useCallback((tabId: string, resolvedPath: string) => {
    let changed = false;
    const nextTabs = tabsRef.current.map((tab) => {
      if (tab.id !== tabId || tab.currentPath === resolvedPath) {
        return tab;
      }
      changed = true;
      const nextHistory = [...tab.history];
      if (tab.historyIndex >= 0 && tab.historyIndex < nextHistory.length) {
        nextHistory[tab.historyIndex] = resolvedPath;
      }
      return {
        ...tab,
        currentPath: resolvedPath,
        history: nextHistory,
      };
    });

    if (changed) {
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
    }
  }, []);

  const updateTabsForRenamedPath = useCallback(
    (
      oldPath: string,
      newPath: string,
    ): { activePathChanged: boolean; nextActivePath: string } => {
      let changed = false;
      let activePathChanged = false;
      let nextActivePath = "";

      const nextTabs = tabsRef.current.map((tab) => {
        const nextCurrentPath = isSameOrDescendantPath(oldPath, tab.currentPath)
          ? replacePathPrefix(tab.currentPath, oldPath, newPath)
          : tab.currentPath;

        let historyChanged = false;
        const nextHistory = tab.history.map((historyPath) => {
          if (!isSameOrDescendantPath(oldPath, historyPath)) {
            return historyPath;
          }
          const replaced = replacePathPrefix(historyPath, oldPath, newPath);
          if (replaced !== historyPath) {
            historyChanged = true;
          }
          return replaced;
        });

        const pathChanged = nextCurrentPath !== tab.currentPath;
        if (tab.id === activeTabIdRef.current) {
          activePathChanged = pathChanged;
          nextActivePath = nextCurrentPath;
        }

        if (!pathChanged && !historyChanged) {
          return tab;
        }

        changed = true;
        return {
          ...tab,
          currentPath: nextCurrentPath,
          history: nextHistory,
        };
      });

      if (changed) {
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
      }

      return { activePathChanged, nextActivePath };
    },
    [],
  );

  const evacuateTabsForTrashedPath = useCallback(
    (
      trashedPath: string,
      fallbackPath: string,
    ): { activePathChanged: boolean; nextActivePath: string } => {
      const normalizedFallback = normalizePath(fallbackPath);
      if (normalizedFallback.length === 0) {
        return { activePathChanged: false, nextActivePath: "" };
      }

      let changed = false;
      let activePathChanged = false;
      let nextActivePath = "";

      const nextTabs = tabsRef.current.map((tab) => {
        if (!isSameOrDescendantPath(trashedPath, tab.currentPath)) {
          if (tab.id === activeTabIdRef.current) {
            nextActivePath = tab.currentPath;
          }
          return tab;
        }

        changed = true;
        const baseHistory =
          tab.historyIndex >= 0
            ? tab.history.slice(0, tab.historyIndex + 1)
            : [];
        const lastHistory = baseHistory[baseHistory.length - 1];
        const nextHistory =
          lastHistory !== undefined &&
          normalizePath(lastHistory) === normalizedFallback
            ? baseHistory
            : [...baseHistory, normalizedFallback];

        if (tab.id === activeTabIdRef.current) {
          activePathChanged = normalizePath(tab.currentPath) !== normalizedFallback;
          nextActivePath = normalizedFallback;
        }

        return {
          ...tab,
          currentPath: normalizedFallback,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
        };
      });

      if (changed) {
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
      }

      return { activePathChanged, nextActivePath };
    },
    [],
  );

  return {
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
  };
}

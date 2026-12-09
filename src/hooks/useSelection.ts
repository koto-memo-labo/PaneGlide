import { useCallback, useMemo, useRef, useState } from "react";
import { FileEntry } from "../types/file";
import { SelectionSnapshot } from "../types/pane";

interface RowClickModifiers {
  metaKey: boolean;
  shiftKey: boolean;
}

/** ファイル一覧の複数選択・範囲選択・フォーカス管理を行うフック */
export function useSelection(visibleEntries: FileEntry[]) {
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);

  const selectedPathsRef = useRef<string[]>(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const anchorPathRef = useRef<string | null>(anchorPath);
  anchorPathRef.current = anchorPath;
  const focusedPathRef = useRef<string | null>(focusedPath);
  focusedPathRef.current = focusedPath;

  const selectedPathSet = useMemo(
    () => new Set(selectedPaths),
    [selectedPaths],
  );

  const selectedEntries = useMemo(
    () => visibleEntries.filter((entry) => selectedPathSet.has(entry.path)),
    [visibleEntries, selectedPathSet],
  );

  const singleSelectedEntry = useMemo(
    () => (selectedEntries.length === 1 ? selectedEntries[0] : null),
    [selectedEntries],
  );

  const clearSelection = useCallback(() => {
    setSelectedPaths([]);
    setAnchorPath(null);
    setFocusedPath(null);
  }, []);

  const selectSingle = useCallback((path: string) => {
    setSelectedPaths([path]);
    setAnchorPath(path);
    setFocusedPath(path);
  }, []);

  const selectMultiple = useCallback((paths: string[]) => {
    const uniquePaths = Array.from(new Set(paths));
    setSelectedPaths(uniquePaths);
    setAnchorPath(uniquePaths[0] ?? null);
    setFocusedPath(uniquePaths[uniquePaths.length - 1] ?? null);
  }, []);

  const selectAll = useCallback(() => {
    if (visibleEntries.length === 0) {
      return;
    }
    const allPaths = visibleEntries.map((entry) => entry.path);
    setSelectedPaths(allPaths);
    setAnchorPath(allPaths[0]);
    setFocusedPath(allPaths[allPaths.length - 1]);
  }, [visibleEntries]);

  const getSelectionSnapshot = useCallback((): SelectionSnapshot => {
    return {
      selectedPaths: [...selectedPathsRef.current],
      anchorPath: anchorPathRef.current,
      focusedPath: focusedPathRef.current,
    };
  }, []);

  const applyMarqueeSelection = useCallback(
    (
      paths: string[],
      nextFocusPath: string | null,
      nextAnchorPath: string | null,
    ) => {
      const uniquePaths = Array.from(new Set(paths));
      setSelectedPaths((prev) =>
        prev.length === uniquePaths.length &&
        prev.every((item, index) => item === uniquePaths[index])
          ? prev
          : uniquePaths,
      );
      setAnchorPath((prev) => (prev === nextAnchorPath ? prev : nextAnchorPath));
      setFocusedPath((prev) => (prev === nextFocusPath ? prev : nextFocusPath));
    },
    [],
  );

  const restoreSelectionSnapshot = useCallback(
    (snapshot: SelectionSnapshot) => {
      const nextSelectedPaths = [...snapshot.selectedPaths];
      selectedPathsRef.current = nextSelectedPaths;
      anchorPathRef.current = snapshot.anchorPath;
      focusedPathRef.current = snapshot.focusedPath;
      setSelectedPaths(nextSelectedPaths);
      setAnchorPath(snapshot.anchorPath);
      setFocusedPath(snapshot.focusedPath);
    },
    [],
  );

  const getRangePaths = useCallback(
    (startPath: string, endPath: string): string[] => {
      const startIndex = visibleEntries.findIndex(
        (entry) => entry.path === startPath,
      );
      const endIndex = visibleEntries.findIndex(
        (entry) => entry.path === endPath,
      );

      if (startIndex < 0 || endIndex < 0) {
        return [endPath];
      }

      const minIndex = Math.min(startIndex, endIndex);
      const maxIndex = Math.max(startIndex, endIndex);
      return visibleEntries
        .slice(minIndex, maxIndex + 1)
        .map((entry) => entry.path);
    },
    [visibleEntries],
  );

  const handleRowClick = useCallback(
    (path: string, modifiers: RowClickModifiers) => {
      if (modifiers.shiftKey) {
        const baseAnchor = anchorPath ?? focusedPath ?? path;
        const rangePaths = getRangePaths(baseAnchor, path);

        if (modifiers.metaKey) {
          setSelectedPaths((prev) =>
            Array.from(new Set([...prev, ...rangePaths])),
          );
        } else {
          setSelectedPaths(rangePaths);
        }

        if (anchorPath === null) {
          setAnchorPath(baseAnchor);
        }
        setFocusedPath(path);
        return;
      }

      if (modifiers.metaKey) {
        setSelectedPaths((prev) =>
          prev.includes(path)
            ? prev.filter((item) => item !== path)
            : [...prev, path],
        );
        setAnchorPath(path);
        setFocusedPath(path);
        return;
      }

      selectSingle(path);
    },
    [anchorPath, focusedPath, getRangePaths, selectSingle],
  );

  const handleRowContextMenuSelect = useCallback(
    (path: string) => {
      if (selectedPathSet.has(path)) {
        setFocusedPath(path);
        return;
      }
      selectSingle(path);
    },
    [selectedPathSet, selectSingle],
  );

  const moveSelection = useCallback(
    (direction: "up" | "down", extend: boolean) => {
      if (visibleEntries.length === 0) {
        return;
      }

      const currentIndex = visibleEntries.findIndex(
        (entry) => entry.path === focusedPath,
      );

      let nextIndex = 0;
      if (currentIndex < 0) {
        nextIndex = direction === "down" ? 0 : visibleEntries.length - 1;
      } else if (direction === "down") {
        nextIndex = Math.min(currentIndex + 1, visibleEntries.length - 1);
      } else {
        nextIndex = Math.max(currentIndex - 1, 0);
      }

      const targetPath = visibleEntries[nextIndex].path;

      if (extend) {
        const baseAnchor = anchorPath ?? focusedPath ?? targetPath;
        const rangePaths = getRangePaths(baseAnchor, targetPath);
        setSelectedPaths(rangePaths);
        if (anchorPath === null) {
          setAnchorPath(baseAnchor);
        }
        setFocusedPath(targetPath);
        return;
      }

      selectSingle(targetPath);
    },
    [visibleEntries, focusedPath, anchorPath, getRangePaths, selectSingle],
  );

  const reconcileWithEntries = useCallback((validPaths: Set<string>) => {
    setSelectedPaths((prev) => {
      const next = prev.filter((path) => validPaths.has(path));
      return next.length === prev.length ? prev : next;
    });
    setAnchorPath((prev) =>
      prev !== null && validPaths.has(prev) ? prev : null,
    );
    setFocusedPath((prev) =>
      prev !== null && validPaths.has(prev) ? prev : null,
    );
  }, []);

  return {
    selectedPaths,
    selectedPathSet,
    selectedEntries,
    singleSelectedEntry,
    anchorPath,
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
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SubdirectoryEntry, TreeRoot } from "../types/file";
import { isMissingDirectoryError } from "../utils/directory";
import {
  getBaseName,
  getParentDir,
  isSameOrDescendantPath,
  normalizePath,
  replacePathPrefix,
} from "../utils/path";

interface LoadChildrenOptions {
  silent?: boolean;
  removeIfMissing?: boolean;
}

/** サブディレクトリ一覧が内容を含めて同一か判定する */
function areSubdirArraysEqual(
  prev: SubdirectoryEntry[] | undefined,
  next: SubdirectoryEntry[],
): boolean {
  if (prev === undefined || prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    if (
      prev[i].path !== next[i].path ||
      prev[i].name !== next[i].name ||
      prev[i].has_subdirectories !== next[i].has_subdirectories
    ) {
      return false;
    }
  }
  return true;
}

/** 親キャッシュ内の対象フォルダ項目が持つ has_subdirectories を最新状態へ同期する */
function syncParentHasSubdirectories(
  map: Record<string, SubdirectoryEntry[]>,
  targetPath: string,
  hasSubdirs: boolean,
): { map: Record<string, SubdirectoryEntry[]>; changed: boolean } {
  const normalizedTarget = normalizePath(targetPath);
  if (normalizedTarget.length === 0 || normalizedTarget === "/") {
    return { map, changed: false };
  }

  const parentPath = getParentDir(normalizedTarget);
  if (!Object.prototype.hasOwnProperty.call(map, parentPath)) {
    return { map, changed: false };
  }

  const parentChildren = map[parentPath];
  let childUpdated = false;
  const nextParentChildren = parentChildren.map((child) => {
    if (
      normalizePath(child.path) === normalizedTarget &&
      child.has_subdirectories !== hasSubdirs
    ) {
      childUpdated = true;
      return {
        ...child,
        has_subdirectories: hasSubdirs,
      };
    }
    return child;
  });

  if (!childUpdated) {
    return { map, changed: false };
  }

  return {
    map: {
      ...map,
      [parentPath]: nextParentChildren,
    },
    changed: true,
  };
}

/** 起点パスから対象ディレクトリの親ディレクトリまでの祖先パス一覧を算出する */
function buildAncestorPaths(basePath: string, targetPath: string): string[] {
  if (targetPath.length === 0) {
    return [];
  }

  const isHomeBase =
    basePath !== "/" &&
    (targetPath === basePath || targetPath.startsWith(`${basePath}/`));

  const root = isHomeBase ? basePath : "/";
  if (targetPath === root) {
    return [];
  }

  const relative =
    root === "/"
      ? targetPath.slice(1)
      : targetPath.slice(root.length + 1);
  const segments = relative.split("/").filter(Boolean);

  if (segments.length <= 1) {
    return [root];
  }

  const ancestors: string[] = [root];
  let current = root === "/" ? "" : root;

  // 現在ディレクトリ自身は展開せず、親ディレクトリまでを展開対象とする
  for (let i = 0; i < segments.length - 1; i += 1) {
    current = `${current}/${segments[i]}`;
    ancestors.push(current);
  }

  return ancestors;
}

/** 左サイドバーのフォルダ階層ツリー状態を管理するフック */
export function useDirectoryTree(homePath: string) {
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set(),
  );
  const [childrenMap, setChildrenMap] = useState<
    Record<string, SubdirectoryEntry[]>
  >({});
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(
    () => new Set(),
  );

  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;

  const expandedPathsRef = useRef(expandedPaths);
  expandedPathsRef.current = expandedPaths;

  const inFlightPromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  const pendingForceReloadRef = useRef<Set<string>>(new Set());
  const pendingRemoveIfMissingRef = useRef<Set<string>>(new Set());

  const roots = useMemo<TreeRoot[]>(() => {
    if (homePath.length === 0) {
      return [];
    }
    if (homePath === "/") {
      return [{ name: "Macintosh HD", path: "/" }];
    }
    return [
      { name: "ホーム", path: homePath },
      { name: "Macintosh HD", path: "/" },
    ];
  }, [homePath]);

  const applyRemovedPath = useCallback((removedPath: string) => {
    const normalizedRemoved = normalizePath(removedPath);
    if (normalizedRemoved.length === 0) {
      return;
    }

    let expandedChanged = false;
    const nextExpanded = new Set<string>();
    for (const expandedPath of expandedPathsRef.current) {
      if (isSameOrDescendantPath(normalizedRemoved, expandedPath)) {
        expandedChanged = true;
      } else {
        nextExpanded.add(expandedPath);
      }
    }
    if (expandedChanged) {
      expandedPathsRef.current = nextExpanded;
      setExpandedPaths(nextExpanded);
    }

    let childrenChanged = false;
    let nextChildrenMap: Record<string, SubdirectoryEntry[]> = {};
    const emptiedKeys: string[] = [];
    for (const [key, children] of Object.entries(childrenMapRef.current)) {
      if (isSameOrDescendantPath(normalizedRemoved, key)) {
        childrenChanged = true;
        continue;
      }

      const filteredChildren = children.filter(
        (child) => !isSameOrDescendantPath(normalizedRemoved, child.path),
      );
      if (filteredChildren.length !== children.length) {
        childrenChanged = true;
        if (filteredChildren.length === 0) {
          emptiedKeys.push(key);
        }
      }
      nextChildrenMap[key] = filteredChildren;
    }

    for (const emptiedKey of emptiedKeys) {
      const synced = syncParentHasSubdirectories(
        nextChildrenMap,
        emptiedKey,
        false,
      );
      if (synced.changed) {
        nextChildrenMap = synced.map;
        childrenChanged = true;
      }
    }

    if (childrenChanged) {
      childrenMapRef.current = nextChildrenMap;
      setChildrenMap(nextChildrenMap);
    }
  }, []);

  const loadChildren = useCallback(
    async (
      path: string,
      force = false,
      options?: LoadChildrenOptions,
    ) => {
      if (path.length === 0) {
        return;
      }

      const silent = options?.silent ?? false;
      const removeIfMissing = options?.removeIfMissing ?? false;

      const existingPromise = inFlightPromisesRef.current.get(path);
      if (existingPromise !== undefined) {
        if (force) {
          pendingForceReloadRef.current.add(path);
          if (removeIfMissing) {
            pendingRemoveIfMissingRef.current.add(path);
          }
        }
        await existingPromise;
        return;
      }

      if (
        !force &&
        Object.prototype.hasOwnProperty.call(childrenMapRef.current, path)
      ) {
        return;
      }

      const run = async () => {
        if (!silent) {
          setLoadingPaths((prev) => {
            const next = new Set(prev);
            next.add(path);
            return next;
          });
        }

        try {
          let shouldCheckMissing = removeIfMissing;
          do {
            pendingForceReloadRef.current.delete(path);
            if (pendingRemoveIfMissingRef.current.delete(path)) {
              shouldCheckMissing = true;
            }
            try {
              const subdirs = await invoke<SubdirectoryEntry[]>(
                "list_subdirectories",
                { path },
              );
              let nextChildrenMap = childrenMapRef.current;
              let mapChanged = false;

              if (!areSubdirArraysEqual(nextChildrenMap[path], subdirs)) {
                nextChildrenMap = {
                  ...nextChildrenMap,
                  [path]: subdirs,
                };
                mapChanged = true;
              }

              // 未展開の子の旧キャッシュが最新 has_subdirectories と矛盾する場合は破棄する
              for (const child of subdirs) {
                if (
                  !expandedPathsRef.current.has(child.path) &&
                  Object.prototype.hasOwnProperty.call(
                    nextChildrenMap,
                    child.path,
                  )
                ) {
                  const cachedHasChildren =
                    nextChildrenMap[child.path].length > 0;
                  if (cachedHasChildren !== child.has_subdirectories) {
                    if (!mapChanged) {
                      nextChildrenMap = { ...nextChildrenMap };
                      mapChanged = true;
                    }
                    delete nextChildrenMap[child.path];
                  }
                }
              }

              const synced = syncParentHasSubdirectories(
                nextChildrenMap,
                path,
                subdirs.length > 0,
              );
              if (synced.changed) {
                nextChildrenMap = synced.map;
                mapChanged = true;
              }

              if (mapChanged) {
                childrenMapRef.current = nextChildrenMap;
                setChildrenMap(nextChildrenMap);
              }
            } catch (err) {
              if (shouldCheckMissing && isMissingDirectoryError(err)) {
                applyRemovedPath(path);
                break;
              }
              // 権限不足等で読めないディレクトリはツリー展開を止めず空扱いとする
              if (
                !Object.prototype.hasOwnProperty.call(
                  childrenMapRef.current,
                  path,
                )
              ) {
                let nextChildrenMap: Record<string, SubdirectoryEntry[]> = {
                  ...childrenMapRef.current,
                  [path]: [],
                };
                const synced = syncParentHasSubdirectories(
                  nextChildrenMap,
                  path,
                  false,
                );
                if (synced.changed) {
                  nextChildrenMap = synced.map;
                }
                childrenMapRef.current = nextChildrenMap;
                setChildrenMap(nextChildrenMap);
              }
            }
          } while (pendingForceReloadRef.current.has(path));
        } finally {
          inFlightPromisesRef.current.delete(path);
          pendingForceReloadRef.current.delete(path);
          pendingRemoveIfMissingRef.current.delete(path);
          if (!silent) {
            setLoadingPaths((prev) => {
              if (!prev.has(path)) {
                return prev;
              }
              const next = new Set(prev);
              next.delete(path);
              return next;
            });
          }
        }
      };

      const promise = run();
      inFlightPromisesRef.current.set(path, promise);
      await promise;
    },
    [applyRemovedPath],
  );

  useEffect(() => {
    if (homePath.length === 0) {
      return;
    }
    setExpandedPaths((prev) => {
      if (prev.has(homePath)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(homePath);
      return next;
    });
    void loadChildren(homePath);
  }, [homePath, loadChildren]);

  const toggleExpand = useCallback(
    (path: string) => {
      const isExpanded = expandedPathsRef.current.has(path);
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });

      if (!isExpanded) {
        void loadChildren(path);
      }
    },
    [loadChildren],
  );

  const syncWithCurrentPath = useCallback(
    (currentPath: string) => {
      if (currentPath.length === 0 || homePath.length === 0) {
        return;
      }

      const ancestors = buildAncestorPaths(homePath, currentPath);
      if (ancestors.length === 0) {
        return;
      }

      setExpandedPaths((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const ancestor of ancestors) {
          if (!next.has(ancestor)) {
            next.add(ancestor);
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      for (const ancestor of ancestors) {
        void loadChildren(ancestor);
      }
    },
    [homePath, loadChildren],
  );

  const refreshTreePaths = useCallback(
    async (paths: string[]) => {
      const targetSet = new Set<string>();
      for (const rawPath of paths) {
        const normalized = normalizePath(rawPath);
        if (normalized.length === 0) {
          continue;
        }
        const candidates = [normalized];
        const parentPath = getParentDir(normalized);
        if (parentPath.length > 0 && parentPath !== normalized) {
          candidates.push(parentPath);
        }
        for (const candidate of candidates) {
          if (
            expandedPathsRef.current.has(candidate) ||
            Object.prototype.hasOwnProperty.call(
              childrenMapRef.current,
              candidate,
            )
          ) {
            targetSet.add(candidate);
          }
        }
      }

      if (targetSet.size === 0) {
        return;
      }

      await Promise.all(
        Array.from(targetSet).map((path) => loadChildren(path, true)),
      );
    },
    [loadChildren],
  );

  const refreshExpandedTreePaths = useCallback(
    async (paths: string[]) => {
      const uniqueNormalized = Array.from(
        new Set(paths.map((path) => normalizePath(path)).filter(Boolean)),
      );
      if (uniqueNormalized.length === 0) {
        return;
      }

      const toReloadSet = new Set<string>();
      const toInvalidateSet = new Set<string>();
      for (const targetPath of uniqueNormalized) {
        const candidates = [targetPath];
        const parentPath = getParentDir(targetPath);
        if (parentPath.length > 0 && parentPath !== targetPath) {
          candidates.push(parentPath);
        }
        for (const candidate of candidates) {
          if (expandedPathsRef.current.has(candidate)) {
            toReloadSet.add(candidate);
            toInvalidateSet.delete(candidate);
          } else if (
            !toReloadSet.has(candidate) &&
            Object.prototype.hasOwnProperty.call(
              childrenMapRef.current,
              candidate,
            )
          ) {
            toInvalidateSet.add(candidate);
          }
        }
      }

      if (toInvalidateSet.size > 0) {
        const nextChildrenMap = { ...childrenMapRef.current };
        for (const stalePath of toInvalidateSet) {
          delete nextChildrenMap[stalePath];
        }
        childrenMapRef.current = nextChildrenMap;
        setChildrenMap(nextChildrenMap);
      }

      if (toReloadSet.size > 0) {
        await Promise.all(
          Array.from(toReloadSet).map((path) =>
            loadChildren(path, true, { silent: true, removeIfMissing: true }),
          ),
        );
      }
    },
    [loadChildren],
  );

  const refreshAllExpandedPaths = useCallback(async () => {
    // 折りたたみ済みの古いキャッシュを破棄し、展開ノードの再読み込みで最新の has_subdirectories を取得し直す
    let invalidated = false;
    const nextChildrenMap: Record<string, SubdirectoryEntry[]> = {};
    for (const [key, children] of Object.entries(childrenMapRef.current)) {
      if (expandedPathsRef.current.has(key)) {
        nextChildrenMap[key] = children;
      } else {
        invalidated = true;
      }
    }
    if (invalidated) {
      childrenMapRef.current = nextChildrenMap;
      setChildrenMap(nextChildrenMap);
    }

    const expanded = Array.from(expandedPathsRef.current).filter(
      (path) => path.length > 0,
    );
    if (expanded.length === 0) {
      return;
    }
    await Promise.all(
      expanded.map((path) =>
        loadChildren(path, true, { silent: true, removeIfMissing: true }),
      ),
    );
  }, [loadChildren]);

  const expandAndLoadPath = useCallback(
    async (path: string) => {
      if (path.length === 0) {
        return;
      }

      if (!expandedPathsRef.current.has(path)) {
        const nextExpanded = new Set(expandedPathsRef.current);
        nextExpanded.add(path);
        expandedPathsRef.current = nextExpanded;
        setExpandedPaths(nextExpanded);
      }

      await loadChildren(path, true);
    },
    [loadChildren],
  );

  const applyRenamedPath = useCallback((oldPath: string, newPath: string) => {
    const normalizedOld = normalizePath(oldPath);
    const normalizedNew = normalizePath(newPath);
    if (
      normalizedOld.length === 0 ||
      normalizedNew.length === 0 ||
      normalizedOld === normalizedNew
    ) {
      return;
    }

    let expandedChanged = false;
    const nextExpanded = new Set<string>();
    for (const expandedPath of expandedPathsRef.current) {
      if (isSameOrDescendantPath(normalizedOld, expandedPath)) {
        nextExpanded.add(
          replacePathPrefix(expandedPath, normalizedOld, normalizedNew),
        );
        expandedChanged = true;
      } else {
        nextExpanded.add(expandedPath);
      }
    }
    if (expandedChanged) {
      expandedPathsRef.current = nextExpanded;
      setExpandedPaths(nextExpanded);
    }

    const sameParent = getParentDir(normalizedOld) === getParentDir(normalizedNew);

    let childrenChanged = false;
    let nextChildrenMap: Record<string, SubdirectoryEntry[]> = {};
    const emptiedKeys: string[] = [];
    for (const [key, children] of Object.entries(childrenMapRef.current)) {
      if (isSameOrDescendantPath(normalizedOld, key)) {
        const nextKey = replacePathPrefix(key, normalizedOld, normalizedNew);
        if (nextKey !== key) {
          childrenChanged = true;
        }
        const nextChildren = children.map((child) => {
          if (!isSameOrDescendantPath(normalizedOld, child.path)) {
            return child;
          }
          const updatedPath = replacePathPrefix(
            child.path,
            normalizedOld,
            normalizedNew,
          );
          if (updatedPath !== child.path) {
            childrenChanged = true;
          }
          return {
            ...child,
            path: updatedPath,
          };
        });
        nextChildrenMap[nextKey] = nextChildren;
        continue;
      }

      if (sameParent) {
        const nextChildren = children.map((child) => {
          if (normalizePath(child.path) === normalizedOld) {
            childrenChanged = true;
            return {
              ...child,
              name: getBaseName(normalizedNew),
              path: normalizedNew,
            };
          }
          return child;
        });
        nextChildrenMap[key] = nextChildren;
      } else {
        const filteredChildren = children.filter(
          (child) => !isSameOrDescendantPath(normalizedOld, child.path),
        );
        if (filteredChildren.length !== children.length) {
          childrenChanged = true;
          if (filteredChildren.length === 0) {
            emptiedKeys.push(key);
          }
        }
        nextChildrenMap[key] = filteredChildren;
      }
    }

    for (const emptiedKey of emptiedKeys) {
      const synced = syncParentHasSubdirectories(
        nextChildrenMap,
        emptiedKey,
        false,
      );
      if (synced.changed) {
        nextChildrenMap = synced.map;
        childrenChanged = true;
      }
    }

    if (childrenChanged) {
      childrenMapRef.current = nextChildrenMap;
      setChildrenMap(nextChildrenMap);
    }
  }, []);

  return {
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
  };
}

import { useCallback, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  BeginSelfOperation,
  FsChangedPayload,
  SelfOperationGuard,
} from "../types/file";
import { normalizePath } from "../utils/path";

const FS_CHANGED_EVENT = "fs-changed";
const SELF_OP_SUPPRESSION_MS = 800;

interface UseFileWatcherOptions {
  watchedPaths: string[];
  isDeferred: boolean;
  onFsChanged: (payload: FsChangedPayload) => Promise<void> | void;
}

/** パス比較用に区切り正規化・NFC 正規化を揃える */
function normalizeCompareKey(rawPath: string): string {
  return normalizePath(rawPath).normalize("NFC");
}

/** 監視対象パス一覧を正規化・重複排除する */
function normalizeUniqueWatchPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawPath of paths) {
    const normalized = normalizePath(rawPath);
    if (normalized.length === 0) {
      continue;
    }
    const key = normalized.normalize("NFC");
    if (!seen.has(key)) {
      seen.add(key);
      result.push(normalized);
    }
  }
  return result;
}

/** 表示中のアクティブタブパスを監視し、自操作抑止と保留反映を制御するフック */
export function useFileWatcher({
  watchedPaths,
  isDeferred,
  onFsChanged,
}: UseFileWatcherOptions) {
  const isDeferredRef = useRef(isDeferred);
  isDeferredRef.current = isDeferred;
  const onFsChangedRef = useRef(onFsChanged);
  onFsChangedRef.current = onFsChanged;

  const activeSelfOpsRef = useRef<Map<string, number>>(new Map());
  const suppressedUntilRef = useRef<Map<string, number>>(new Map());
  const pendingChangedDirsRef = useRef<Map<string, string>>(new Map());
  const pendingRemovedDirsRef = useRef<Map<string, string>>(new Map());
  const isFlushingRef = useRef(false);

  const normalizedWatchPaths = useMemo(
    () => normalizeUniqueWatchPaths(watchedPaths),
    [watchedPaths],
  );

  const watchSignature = normalizedWatchPaths.join("\n");
  const lastSentSignatureRef = useRef<string | null>(null);

  const syncWatchedDirsNow = useCallback(async (nextPaths: string[]) => {
    const normalized = normalizeUniqueWatchPaths(nextPaths);
    lastSentSignatureRef.current = normalized.join("\n");
    try {
      await invoke("set_watched_dirs", { paths: normalized });
    } catch {
      // 非 Tauri 環境や初期化直前の呼び出し失敗時はアプリ継続を優先する
    }
  }, []);

  useEffect(() => {
    if (lastSentSignatureRef.current === watchSignature) {
      return;
    }
    lastSentSignatureRef.current = watchSignature;

    void invoke("set_watched_dirs", { paths: normalizedWatchPaths }).catch(
      () => {
        // 非 Tauri 環境や初期化直前の呼び出し失敗時はアプリ継続を優先する
      },
    );
  }, [watchSignature, normalizedWatchPaths]);

  useEffect(() => {
    return () => {
      void invoke("set_watched_dirs", { paths: [] }).catch(() => {});
    };
  }, []);

  const isDirSuppressed = useCallback((rawPath: string): boolean => {
    const key = normalizeCompareKey(rawPath);
    if (key.length === 0) {
      return false;
    }
    if ((activeSelfOpsRef.current.get(key) ?? 0) > 0) {
      return true;
    }
    const until = suppressedUntilRef.current.get(key);
    if (until === undefined) {
      return false;
    }
    if (Date.now() < until) {
      return true;
    }
    suppressedUntilRef.current.delete(key);
    return false;
  }, []);

  const beginSelfOperation = useCallback<BeginSelfOperation>(
    (dirs: string[]): SelfOperationGuard => {
      const trackedKeys = new Set<string>();
      let ended = false;

      const trackDirs = (targetDirs: string[]) => {
        if (ended) {
          return;
        }
        for (const rawDir of targetDirs) {
          const key = normalizeCompareKey(rawDir);
          if (key.length === 0 || trackedKeys.has(key)) {
            continue;
          }
          trackedKeys.add(key);
          const count = activeSelfOpsRef.current.get(key) ?? 0;
          activeSelfOpsRef.current.set(key, count + 1);
          pendingChangedDirsRef.current.delete(key);
        }
      };

      trackDirs(dirs);

      return {
        addDirs: trackDirs,
        end: () => {
          if (ended) {
            return;
          }
          ended = true;
          const expireAt = Date.now() + SELF_OP_SUPPRESSION_MS;
          for (const key of trackedKeys) {
            const count = activeSelfOpsRef.current.get(key) ?? 0;
            if (count <= 1) {
              activeSelfOpsRef.current.delete(key);
            } else {
              activeSelfOpsRef.current.set(key, count - 1);
            }
            const prevUntil = suppressedUntilRef.current.get(key) ?? 0;
            suppressedUntilRef.current.set(key, Math.max(prevUntil, expireAt));
            pendingChangedDirsRef.current.delete(key);
          }
        },
      };
    },
    [],
  );

  const flushPending = useCallback(async () => {
    if (isFlushingRef.current || isDeferredRef.current) {
      return;
    }
    isFlushingRef.current = true;

    try {
      while (!isDeferredRef.current) {
        const hasPending =
          pendingRemovedDirsRef.current.size > 0 ||
          pendingChangedDirsRef.current.size > 0;
        if (!hasPending) {
          break;
        }

        const removedDirs = Array.from(pendingRemovedDirsRef.current.values());
        const removedKeys = new Set(pendingRemovedDirsRef.current.keys());
        const changedDirs: string[] = [];

        for (const [key, dir] of pendingChangedDirsRef.current.entries()) {
          if (!removedKeys.has(key) && !isDirSuppressed(dir)) {
            changedDirs.push(dir);
          }
        }

        pendingRemovedDirsRef.current.clear();
        pendingChangedDirsRef.current.clear();

        if (removedDirs.length === 0 && changedDirs.length === 0) {
          continue;
        }

        await onFsChangedRef.current({
          changed_dirs: changedDirs,
          removed_dirs: removedDirs,
        });
      }
    } finally {
      isFlushingRef.current = false;
    }
  }, [isDirSuppressed]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    const subscribe = async () => {
      try {
        const fn = await listen<FsChangedPayload>(
          FS_CHANGED_EVENT,
          (event) => {
            if (disposed) {
              return;
            }
            const { changed_dirs, removed_dirs } = event.payload;

            // removed_dirs（対象ディレクトリ自身の消失）は 800ms 抑止せず退避・整合判定へ渡す
            for (const dir of removed_dirs) {
              const key = normalizeCompareKey(dir);
              if (key.length === 0) {
                continue;
              }
              pendingRemovedDirsRef.current.set(key, dir);
              pendingChangedDirsRef.current.delete(key);
            }

            // changed_dirs のみ自操作の 800ms 抑止ウィンドウで二重リフレッシュを防ぐ
            for (const dir of changed_dirs) {
              const key = normalizeCompareKey(dir);
              if (key.length === 0) {
                continue;
              }
              if (
                pendingRemovedDirsRef.current.has(key) ||
                isDirSuppressed(dir)
              ) {
                continue;
              }
              pendingChangedDirsRef.current.set(key, dir);
            }

            if (!isDeferredRef.current) {
              void flushPending();
            }
          },
        );

        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
      } catch {
        // 非 Tauri 環境ではイベント購読をスキップする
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
  }, [isDirSuppressed, flushPending]);

  useEffect(() => {
    if (!isDeferred) {
      void flushPending();
    }
  }, [isDeferred, flushPending]);

  return {
    beginSelfOperation,
    syncWatchedDirsNow,
  };
}

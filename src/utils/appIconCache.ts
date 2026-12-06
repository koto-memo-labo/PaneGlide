import { invoke } from "@tauri-apps/api/core";
import { normalizePath } from "./path";

/** アイコン取得対象を表す情報 */
export interface AppIconTarget {
  path: string;
  modified?: number | null;
}

interface AppIconCacheEntry {
  dataUrl: string | null;
  modified: number | null;
}

const MAX_CACHE_ENTRIES = 400;
const FETCH_CHUNK_SIZE = 48;

const iconCache = new Map<string, AppIconCacheEntry>();
const inFlightPaths = new Set<string>();
const listeners = new Set<() => void>();
let cacheVersion = 0;

function notifyListeners(): void {
  cacheVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

function setCacheEntry(key: string, entry: AppIconCacheEntry): void {
  if (iconCache.has(key)) {
    iconCache.delete(key);
  }
  iconCache.set(key, entry);

  while (iconCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = iconCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    iconCache.delete(oldestKey);
  }
}

/** キャッシュ更新を購読する（useSyncExternalStore 用） */
export function subscribeAppIconCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 現在のキャッシュバージョンを返す（useSyncExternalStore 用） */
export function getAppIconCacheVersion(): number {
  return cacheVersion;
}

/** キャッシュ済みアイコン URL を返す（未取得は undefined、取得失敗ネガティブキャッシュは null） */
export function getCachedAppIcon(
  path: string,
  modified?: number | null,
): string | null | undefined {
  const key = normalizePath(path);
  if (key.length === 0) {
    return undefined;
  }

  const existing = iconCache.get(key);
  if (existing === undefined) {
    return undefined;
  }

  if (
    modified !== undefined &&
    modified !== null &&
    existing.modified !== null &&
    existing.modified !== modified
  ) {
    return undefined;
  }

  // LRU 順位を最新化（modified が未設定だったエントリには補完する）
  const nextModified =
    existing.modified === null && modified !== undefined ? modified : existing.modified;
  iconCache.delete(key);
  iconCache.set(key, {
    dataUrl: existing.dataUrl,
    modified: nextModified,
  });

  return existing.dataUrl;
}

/** 未キャッシュかつ未リクエストの .app パスをバックエンドへ一括取得要求する */
export function requestAppIcons(targets: readonly AppIconTarget[]): void {
  const pendingItems: Array<{ key: string; modified: number | null }> = [];
  const seenKeys = new Set<string>();

  for (const target of targets) {
    const key = normalizePath(target.path);
    if (key.length === 0 || seenKeys.has(key) || inFlightPaths.has(key)) {
      continue;
    }
    seenKeys.add(key);

    const existing = iconCache.get(key);
    const targetModified = target.modified ?? null;
    const isStale =
      existing !== undefined &&
      targetModified !== null &&
      existing.modified !== null &&
      existing.modified !== targetModified;

    if (existing !== undefined && !isStale) {
      continue;
    }

    pendingItems.push({ key, modified: targetModified });
  }

  if (pendingItems.length === 0) {
    return;
  }

  for (const item of pendingItems) {
    inFlightPaths.add(item.key);
  }

  void fetchChunksSequentially(pendingItems);
}

async function fetchChunksSequentially(
  items: ReadonlyArray<{ key: string; modified: number | null }>,
): Promise<void> {
  for (let i = 0; i < items.length; i += FETCH_CHUNK_SIZE) {
    const chunk = items.slice(i, i + FETCH_CHUNK_SIZE);
    const chunkPaths = chunk.map((item) => item.key);

    try {
      const result = await invoke<Record<string, string>>("get_app_icons", {
        paths: chunkPaths,
      });

      let updated = false;
      for (const item of chunk) {
        const dataUrl = Object.prototype.hasOwnProperty.call(result, item.key)
          ? result[item.key]
          : null;
        setCacheEntry(item.key, {
          dataUrl: typeof dataUrl === "string" && dataUrl.length > 0 ? dataUrl : null,
          modified: item.modified,
        });
        updated = true;
      }

      if (updated) {
        notifyListeners();
      }
    } catch {
      // 取得コマンド自体が失敗した場合はフォールバック SVG を維持する
    } finally {
      for (const item of chunk) {
        inFlightPaths.delete(item.key);
      }
    }
  }
}

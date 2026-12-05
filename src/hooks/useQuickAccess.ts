import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  QuickAccessEntry,
  QuickAccessItem,
  StoredCustomQuickAccessItem,
  SubdirectoryEntry,
  VolumeInfo,
} from "../types/file";
import {
  getBaseName,
  isSameOrDescendantPath,
  normalizePath,
  replacePathPrefix,
} from "../utils/path";

const STORAGE_KEY = "paneglide:quick-access-custom:v1";

interface UseQuickAccessOptions {
  volumes: VolumeInfo[];
  volumesLoaded: boolean;
}

interface LoadedCustomItems {
  items: StoredCustomQuickAccessItem[];
  needsSave: boolean;
}

interface ResolvedQuickAccessState {
  isAvailable: boolean;
  resolvedPath: string;
  matchedVolume: VolumeInfo | null;
}

/** パス比較用に区切り正規化・NFC 正規化を揃える */
function normalizeCompareKey(rawPath: string): string {
  return normalizePath(rawPath).normalize("NFC");
}

/** ユーザー追加クイックアクセスとして有効な絶対パス文字列か検証・正規化する */
function parseValidCustomPath(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const normalized = normalizePath(trimmed);
  if (
    normalized.length === 0 ||
    !normalized.startsWith("/") ||
    normalized === "/"
  ) {
    return null;
  }
  return normalized;
}

/** 空でない文字列または null へ正規化する */
function normalizeOptionalString(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** `/Volumes/<VolumeName>/...` 形式のパスからボリュームルートと相対パスを抽出する */
function extractVolumesRootFromPath(
  rawPath: string,
): { volumeRoot: string; relativePath: string } | null {
  const normalized = normalizePath(rawPath);
  if (!normalized.startsWith("/Volumes/")) {
    return null;
  }
  const rest = normalized.slice("/Volumes/".length);
  if (rest.length === 0) {
    return null;
  }
  const slashIndex = rest.indexOf("/");
  if (slashIndex < 0) {
    return {
      volumeRoot: `/Volumes/${rest}`,
      relativePath: "",
    };
  }
  return {
    volumeRoot: `/Volumes/${rest.slice(0, slashIndex)}`,
    relativePath: rest.slice(slashIndex + 1),
  };
}

/** 指定パスが所属するマウント中外部ボリュームを最長一致で検索する */
function findMatchingVolumeByPath(
  rawPath: string,
  volumes: VolumeInfo[],
): VolumeInfo | null {
  const targetKey = normalizeCompareKey(rawPath);
  if (targetKey.length === 0) {
    return null;
  }

  let matched: VolumeInfo | null = null;
  let matchedLen = 0;

  for (const volume of volumes) {
    const volKey = normalizeCompareKey(volume.path);
    if (
      volKey.length > matchedLen &&
      isSameOrDescendantPath(volKey, targetKey)
    ) {
      matched = volume;
      matchedLen = volKey.length;
    }
  }

  return matched;
}

/** ボリュームルートと相対パスから実パスを組み立てる */
function joinVolumePath(
  volumeRoot: string,
  relativePath: string | null,
): string {
  const normalizedRoot = normalizePath(volumeRoot);
  if (relativePath === null || relativePath.length === 0) {
    return normalizedRoot;
  }
  const trimmedRel = relativePath.replace(/^\/+/, "");
  if (trimmedRel.length === 0) {
    return normalizedRoot;
  }
  return normalizePath(`${normalizedRoot}/${trimmedRel}`);
}

/** パスと現在マウント中のボリューム一覧から永続化用項目を構築する */
function buildStoredItemForPath(
  rawPath: string,
  volumes: VolumeInfo[],
): StoredCustomQuickAccessItem | null {
  const normalized = parseValidCustomPath(rawPath);
  if (normalized === null) {
    return null;
  }

  const matchedVolume = findMatchingVolumeByPath(normalized, volumes);
  if (matchedVolume !== null) {
    const volumeRoot = normalizePath(matchedVolume.path);
    const nTarget = normalized.normalize("NFC");
    const nRoot = volumeRoot.normalize("NFC");
    const relativePath =
      nTarget === nRoot
        ? ""
        : nTarget.slice(nRoot === "/" ? 1 : nRoot.length + 1);
    return {
      path: normalized,
      volumeUuid: normalizeOptionalString(matchedVolume.volume_uuid),
      volumeRoot,
      relativePath,
    };
  }

  const fallbackVolume = extractVolumesRootFromPath(normalized);
  if (fallbackVolume !== null) {
    return {
      path: normalized,
      volumeUuid: null,
      volumeRoot: fallbackVolume.volumeRoot,
      relativePath: fallbackVolume.relativePath,
    };
  }

  return {
    path: normalized,
    volumeUuid: null,
    volumeRoot: null,
    relativePath: null,
  };
}

/** 永続化項目を一意に識別する ID を生成する */
function getCustomItemId(item: StoredCustomQuickAccessItem): string {
  if (item.volumeUuid !== null) {
    const relKey = (item.relativePath ?? "").normalize("NFC");
    return `custom:uuid:${item.volumeUuid}:${relKey}`;
  }
  return `custom:path:${normalizeCompareKey(item.path)}`;
}

/** 永続化項目の接続状態と現在の実パスを解決する */
function resolveCustomQuickAccessState(
  item: StoredCustomQuickAccessItem,
  volumes: VolumeInfo[],
): ResolvedQuickAccessState {
  if (item.volumeUuid !== null) {
    const matched = volumes.find(
      (volume) =>
        volume.volume_uuid !== null &&
        volume.volume_uuid.trim() === item.volumeUuid,
    );
    if (matched === undefined) {
      return {
        isAvailable: false,
        resolvedPath: item.path,
        matchedVolume: null,
      };
    }
    return {
      isAvailable: true,
      resolvedPath: joinVolumePath(matched.path, item.relativePath),
      matchedVolume: matched,
    };
  }

  if (item.volumeRoot !== null) {
    const expectedRootKey = normalizeCompareKey(item.volumeRoot);
    const matched = volumes.find(
      (volume) => normalizeCompareKey(volume.path) === expectedRootKey,
    );
    if (matched === undefined) {
      return {
        isAvailable: false,
        resolvedPath: item.path,
        matchedVolume: null,
      };
    }
    return {
      isAvailable: true,
      resolvedPath: joinVolumePath(matched.path, item.relativePath),
      matchedVolume: matched,
    };
  }

  return {
    isAvailable: true,
    resolvedPath: item.path,
    matchedVolume: null,
  };
}

/** 2つの永続化項目が全フィールド一致するか判定する */
function areStoredItemsEqual(
  a: StoredCustomQuickAccessItem,
  b: StoredCustomQuickAccessItem,
): boolean {
  return (
    a.path === b.path &&
    a.volumeUuid === b.volumeUuid &&
    a.volumeRoot === b.volumeRoot &&
    a.relativePath === b.relativePath
  );
}

/** 2つの永続化配列が順序を含めて完全一致するか判定する */
function areStoredItemArraysEqual(
  a: StoredCustomQuickAccessItem[],
  b: StoredCustomQuickAccessItem[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (!areStoredItemsEqual(a[i], b[i])) {
      return false;
    }
  }
  return true;
}

/** マウント中のボリューム情報を用いて UUID 補完およびボリューム名変更時のパス追従を行う */
function reconcileStoredItemsWithVolumes(
  items: StoredCustomQuickAccessItem[],
  volumes: VolumeInfo[],
): { items: StoredCustomQuickAccessItem[]; changed: boolean } {
  let changed = false;

  const nextItems = items.map((item) => {
    const resolved = resolveCustomQuickAccessState(item, volumes);
    if (resolved.matchedVolume === null) {
      return item;
    }

    const nextRoot = normalizePath(resolved.matchedVolume.path);
    const matchedUuid = normalizeOptionalString(
      resolved.matchedVolume.volume_uuid,
    );
    const nextUuid = item.volumeUuid ?? matchedUuid;
    const nextRel = item.relativePath ?? "";
    const nextPath = joinVolumePath(nextRoot, nextRel);

    const updated: StoredCustomQuickAccessItem = {
      path: nextPath,
      volumeUuid: nextUuid,
      volumeRoot: nextRoot,
      relativePath: nextRel,
    };

    if (!areStoredItemsEqual(item, updated)) {
      changed = true;
      return updated;
    }
    return item;
  });

  return { items: nextItems, changed };
}

/** 追加順を維持したまま、デフォルト項目との一致（内蔵のみ）および ID 重複を除去する */
function dedupeCustomItems(
  items: StoredCustomQuickAccessItem[],
  defaultPathSet: Set<string>,
  volumes: VolumeInfo[],
): StoredCustomQuickAccessItem[] {
  const seenIds = new Set<string>();
  const seenResolvedKeys = new Set<string>();
  const result: StoredCustomQuickAccessItem[] = [];

  for (const item of items) {
    const normalizedPath = parseValidCustomPath(item.path);
    if (normalizedPath === null) {
      continue;
    }

    if (
      item.volumeRoot === null &&
      defaultPathSet.has(normalizeCompareKey(normalizedPath))
    ) {
      continue;
    }

    const id = getCustomItemId(item);
    if (seenIds.has(id)) {
      continue;
    }

    const resolved = resolveCustomQuickAccessState(item, volumes);
    if (resolved.isAvailable) {
      const resolvedKey = normalizeCompareKey(resolved.resolvedPath);
      if (defaultPathSet.has(resolvedKey) || seenResolvedKeys.has(resolvedKey)) {
        continue;
      }
      seenResolvedKeys.add(resolvedKey);
    }

    seenIds.add(id);
    result.push(item);
  }

  return result;
}

/** 未知の値（レガシー文字列または新形式オブジェクト）を StoredCustomQuickAccessItem へ安全に変換する */
function parseStoredEntry(
  rawEntry: unknown,
): { item: StoredCustomQuickAccessItem; migrated: boolean } | null {
  if (typeof rawEntry === "string") {
    const normalized = parseValidCustomPath(rawEntry);
    if (normalized === null) {
      return null;
    }
    const extracted = extractVolumesRootFromPath(normalized);
    if (extracted !== null) {
      return {
        item: {
          path: normalized,
          volumeUuid: null,
          volumeRoot: extracted.volumeRoot,
          relativePath: extracted.relativePath,
        },
        migrated: true,
      };
    }
    return {
      item: {
        path: normalized,
        volumeUuid: null,
        volumeRoot: null,
        relativePath: null,
      },
      migrated: true,
    };
  }

  if (
    typeof rawEntry !== "object" ||
    rawEntry === null ||
    Array.isArray(rawEntry)
  ) {
    return null;
  }

  const record = rawEntry as Record<string, unknown>;
  const normalizedPath = parseValidCustomPath(record.path);
  if (normalizedPath === null) {
    return null;
  }

  const volumeUuid = normalizeOptionalString(record.volumeUuid);
  const volumeRoot = parseValidCustomPath(record.volumeRoot);
  let relativePath =
    typeof record.relativePath === "string"
      ? record.relativePath.trim().replace(/^\/+/, "")
      : null;

  if (volumeRoot === null) {
    if (volumeUuid !== null) {
      // UUID があるのに volumeRoot が破損している場合は無効とみなさず、/Volumes 形式から補完を試みる
      const extracted = extractVolumesRootFromPath(normalizedPath);
      return {
        item: {
          path: normalizedPath,
          volumeUuid,
          volumeRoot: extracted?.volumeRoot ?? null,
          relativePath: relativePath ?? extracted?.relativePath ?? null,
        },
        migrated: true,
      };
    }
    return {
      item: {
        path: normalizedPath,
        volumeUuid: null,
        volumeRoot: null,
        relativePath: null,
      },
      migrated:
        record.path !== normalizedPath ||
        record.volumeUuid !== null ||
        record.volumeRoot !== null ||
        record.relativePath !== null,
    };
  }

  if (relativePath === null) {
    const extracted = extractVolumesRootFromPath(normalizedPath);
    relativePath = extracted?.relativePath ?? "";
  }

  const item: StoredCustomQuickAccessItem = {
    path: normalizedPath,
    volumeUuid,
    volumeRoot,
    relativePath,
  };
  const needsNormalization =
    record.path !== item.path ||
    record.volumeUuid !== item.volumeUuid ||
    record.volumeRoot !== item.volumeRoot ||
    record.relativePath !== item.relativePath;

  return { item, migrated: needsNormalization };
}

/** localStorage からユーザー追加クイックアクセス一覧を安全に読み込む */
function loadStoredCustomItems(): LoadedCustomItems {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return { items: [], needsSave: false };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { items: [], needsSave: true };
    }

    const seenIds = new Set<string>();
    const items: StoredCustomQuickAccessItem[] = [];
    let needsSave = false;

    for (const rawEntry of parsed) {
      const result = parseStoredEntry(rawEntry);
      if (result === null) {
        needsSave = true;
        continue;
      }
      if (result.migrated) {
        needsSave = true;
      }
      const id = getCustomItemId(result.item);
      if (seenIds.has(id)) {
        needsSave = true;
        continue;
      }
      seenIds.add(id);
      items.push(result.item);
    }

    return { items, needsSave };
  } catch {
    return { items: [], needsSave: false };
  }
}

/** localStorage へユーザー追加クイックアクセス一覧を安全に保存する */
function saveStoredCustomItems(items: StoredCustomQuickAccessItem[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ストレージ制限や無効環境でもアプリを継続させる
  }
}

/** 指定パスがアクセス可能な実在ディレクトリか既存コマンドで判定する */
async function checkDirectoryExists(path: string): Promise<boolean> {
  try {
    await invoke<SubdirectoryEntry[]>("list_subdirectories", { path });
    return true;
  } catch {
    return false;
  }
}

/** サイドバーのクイックアクセス項目（デフォルト＋ユーザー追加・UUID 永続化・連動）を管理するフック */
export function useQuickAccess({
  volumes,
  volumesLoaded,
}: UseQuickAccessOptions) {
  const [defaultItems, setDefaultItems] = useState<QuickAccessItem[]>([]);
  const [customItems, setCustomItems] = useState<StoredCustomQuickAccessItem[]>(
    [],
  );
  const [defaultsInitialized, setDefaultsInitialized] = useState(false);

  const defaultPathSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of defaultItems) {
      const key = normalizeCompareKey(item.path);
      if (key.length > 0) {
        set.add(key);
      }
    }
    return set;
  }, [defaultItems]);

  const defaultPathSetRef = useRef<Set<string>>(defaultPathSet);
  defaultPathSetRef.current = defaultPathSet;
  const customItemsRef = useRef<StoredCustomQuickAccessItem[]>(customItems);
  customItemsRef.current = customItems;
  const volumesRef = useRef<VolumeInfo[]>(volumes);
  volumesRef.current = volumes;
  const volumesLoadedRef = useRef(volumesLoaded);
  volumesLoadedRef.current = volumesLoaded;

  const isMountedRef = useRef(true);
  const initSeqRef = useRef(0);
  const pruneSeqRef = useRef(0);
  const startupPruneDoneRef = useRef(false);
  const storedNeedsSaveRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const commitCustomItems = useCallback(
    (nextItems: StoredCustomQuickAccessItem[]) => {
      customItemsRef.current = nextItems;
      setCustomItems(nextItems);
      saveStoredCustomItems(nextItems);
    },
    [],
  );

  const initializeQuickAccess = useCallback(async (items: QuickAccessItem[]) => {
    initSeqRef.current += 1;
    pruneSeqRef.current += 1;
    startupPruneDoneRef.current = false;

    setDefaultItems(items);
    const nextDefaultSet = new Set<string>();
    for (const item of items) {
      const key = normalizeCompareKey(item.path);
      if (key.length > 0) {
        nextDefaultSet.add(key);
      }
    }
    defaultPathSetRef.current = nextDefaultSet;

    const loaded = loadStoredCustomItems();
    storedNeedsSaveRef.current = loaded.needsSave;

    const deduped = dedupeCustomItems(
      [...loaded.items, ...customItemsRef.current],
      nextDefaultSet,
      volumesRef.current,
    );
    customItemsRef.current = deduped;
    setCustomItems(deduped);
    setDefaultsInitialized(true);
  }, []);

  // 初回起動時の存在チェック・レガシーデータ補完は volumes の初回取得完了後に実行して未接続ボリューム項目の誤削除を防ぐ
  useEffect(() => {
    if (!defaultsInitialized || !volumesLoaded || startupPruneDoneRef.current) {
      return;
    }
    startupPruneDoneRef.current = true;

    const capturedInitSeq = initSeqRef.current;

    const runStartupCleanup = async () => {
      const reconciled = reconcileStoredItemsWithVolumes(
        customItemsRef.current,
        volumesRef.current,
      );
      const deduped = dedupeCustomItems(
        reconciled.items,
        defaultPathSetRef.current,
        volumesRef.current,
      );
      let workingItems = deduped;

      if (!areStoredItemArraysEqual(customItemsRef.current, deduped)) {
        customItemsRef.current = deduped;
        setCustomItems(deduped);
      }

      const availableCandidates = workingItems
        .map((item) => ({
          id: getCustomItemId(item),
          state: resolveCustomQuickAccessState(item, volumesRef.current),
        }))
        .filter((entry) => entry.state.isAvailable);

      let missingIds = new Set<string>();
      if (availableCandidates.length > 0) {
        const existenceResults = await Promise.all(
          availableCandidates.map(async (candidate) => ({
            id: candidate.id,
            exists: await checkDirectoryExists(candidate.state.resolvedPath),
          })),
        );

        if (!isMountedRef.current || initSeqRef.current !== capturedInitSeq) {
          return;
        }

        const missingCandidateIds = new Set(
          existenceResults
            .filter((result) => !result.exists)
            .map((result) => result.id),
        );

        if (missingCandidateIds.size > 0) {
          // チェック中にボリュームが抜去された場合は未接続（isAvailable = false）として保護する
          missingIds = new Set(
            customItemsRef.current
              .filter((item) => {
                const id = getCustomItemId(item);
                if (!missingCandidateIds.has(id)) {
                  return false;
                }
                return resolveCustomQuickAccessState(item, volumesRef.current)
                  .isAvailable;
              })
              .map((item) => getCustomItemId(item)),
          );
        }
      }

      if (missingIds.size > 0) {
        workingItems = customItemsRef.current.filter(
          (item) => !missingIds.has(getCustomItemId(item)),
        );
        customItemsRef.current = workingItems;
        setCustomItems(workingItems);
        saveStoredCustomItems(workingItems);
        storedNeedsSaveRef.current = false;
        return;
      }

      if (storedNeedsSaveRef.current || reconciled.changed) {
        saveStoredCustomItems(customItemsRef.current);
        storedNeedsSaveRef.current = false;
      }
    };

    void runStartupCleanup();
  }, [defaultsInitialized, volumesLoaded]);

  // ボリューム接続・再接続・名称変更時に UUID 補完および実パス追従を行う
  useEffect(() => {
    if (!volumesLoaded || customItemsRef.current.length === 0) {
      return;
    }

    const reconciled = reconcileStoredItemsWithVolumes(
      customItemsRef.current,
      volumes,
    );
    if (!reconciled.changed) {
      return;
    }

    const deduped = dedupeCustomItems(
      reconciled.items,
      defaultPathSetRef.current,
      volumes,
    );
    commitCustomItems(deduped);
  }, [volumes, volumesLoaded, commitCustomItems]);

  const addCustomQuickAccess = useCallback(
    (rawPath: string) => {
      const nextItem = buildStoredItemForPath(rawPath, volumesRef.current);
      if (nextItem === null) {
        return;
      }

      const nextResolved = resolveCustomQuickAccessState(
        nextItem,
        volumesRef.current,
      );
      const nextResolvedKey = normalizeCompareKey(nextResolved.resolvedPath);
      if (defaultPathSetRef.current.has(nextResolvedKey)) {
        return;
      }

      const nextId = getCustomItemId(nextItem);
      const alreadyExists = customItemsRef.current.some((item) => {
        if (getCustomItemId(item) === nextId) {
          return true;
        }
        const resolved = resolveCustomQuickAccessState(item, volumesRef.current);
        return (
          resolved.isAvailable &&
          normalizeCompareKey(resolved.resolvedPath) === nextResolvedKey
        );
      });
      if (alreadyExists) {
        return;
      }

      const nextItems = [...customItemsRef.current, nextItem];
      commitCustomItems(nextItems);
    },
    [commitCustomItems],
  );

  const removeCustomQuickAccessById = useCallback(
    (id: string) => {
      if (id.length === 0) {
        return;
      }
      const nextItems = customItemsRef.current.filter(
        (item) => getCustomItemId(item) !== id,
      );
      if (nextItems.length === customItemsRef.current.length) {
        return;
      }
      commitCustomItems(nextItems);
    },
    [commitCustomItems],
  );

  const removeCustomQuickAccess = useCallback(
    (rawPath: string) => {
      const targetKey = normalizeCompareKey(rawPath);
      if (targetKey.length === 0) {
        return;
      }

      const nextItems = customItemsRef.current.filter((item) => {
        const resolved = resolveCustomQuickAccessState(item, volumesRef.current);
        if (!resolved.isAvailable) {
          return true;
        }
        return normalizeCompareKey(resolved.resolvedPath) !== targetKey;
      });
      if (nextItems.length === customItemsRef.current.length) {
        return;
      }
      commitCustomItems(nextItems);
    },
    [commitCustomItems],
  );

  const syncTrashedPath = useCallback(
    (trashedPath: string) => {
      const normalizedTrashed = normalizePath(trashedPath);
      if (normalizedTrashed.length === 0) {
        return;
      }

      const nextItems = customItemsRef.current.filter((item) => {
        const resolved = resolveCustomQuickAccessState(item, volumesRef.current);
        if (!resolved.isAvailable) {
          return true;
        }
        return !isSameOrDescendantPath(normalizedTrashed, resolved.resolvedPath);
      });
      if (nextItems.length === customItemsRef.current.length) {
        return;
      }
      commitCustomItems(nextItems);
    },
    [commitCustomItems],
  );

  const syncRenamedPath = useCallback(
    (oldPath: string, newPath: string) => {
      const normalizedOld = normalizePath(oldPath);
      const normalizedNew = normalizePath(newPath);
      if (
        normalizedOld.length === 0 ||
        normalizedNew.length === 0 ||
        normalizedOld === normalizedNew
      ) {
        return;
      }

      let changed = false;
      const replaced: StoredCustomQuickAccessItem[] = [];

      for (const item of customItemsRef.current) {
        const resolved = resolveCustomQuickAccessState(item, volumesRef.current);
        if (
          !resolved.isAvailable ||
          !isSameOrDescendantPath(normalizedOld, resolved.resolvedPath)
        ) {
          replaced.push(item);
          continue;
        }

        const nextPath = replacePathPrefix(
          resolved.resolvedPath,
          normalizedOld,
          normalizedNew,
        );
        const rebuilt = buildStoredItemForPath(nextPath, volumesRef.current);
        if (rebuilt !== null) {
          if (!areStoredItemsEqual(item, rebuilt)) {
            changed = true;
          }
          replaced.push(rebuilt);
        } else {
          replaced.push(item);
        }
      }

      if (!changed) {
        return;
      }

      const nextItems = dedupeCustomItems(
        replaced,
        defaultPathSetRef.current,
        volumesRef.current,
      );
      commitCustomItems(nextItems);
    },
    [commitCustomItems],
  );

  const pruneMissingCustomPaths = useCallback(
    async (parentDirs?: string[]) => {
      if (!volumesLoadedRef.current) {
        return;
      }

      const currentItems = customItemsRef.current;
      if (currentItems.length === 0) {
        return;
      }

      const availableItems = currentItems
        .map((item) => ({
          id: getCustomItemId(item),
          state: resolveCustomQuickAccessState(item, volumesRef.current),
        }))
        .filter((entry) => entry.state.isAvailable);

      if (availableItems.length === 0) {
        return;
      }

      let candidates = availableItems;
      if (parentDirs !== undefined) {
        const normalizedParents = parentDirs
          .map((dir) => normalizeCompareKey(dir))
          .filter((dir) => dir.length > 0);
        if (normalizedParents.length === 0) {
          return;
        }
        candidates = availableItems.filter((entry) => {
          const resolvedKey = normalizeCompareKey(entry.state.resolvedPath);
          return normalizedParents.some((parentDir) =>
            isSameOrDescendantPath(parentDir, resolvedKey),
          );
        });
        if (candidates.length === 0) {
          return;
        }
      }

      const seq = ++pruneSeqRef.current;
      const capturedInitSeq = initSeqRef.current;

      const existenceResults = await Promise.all(
        candidates.map(async (candidate) => ({
          id: candidate.id,
          exists: await checkDirectoryExists(candidate.state.resolvedPath),
        })),
      );

      if (
        !isMountedRef.current ||
        initSeqRef.current !== capturedInitSeq ||
        pruneSeqRef.current !== seq
      ) {
        return;
      }

      const missingCandidateIds = new Set(
        existenceResults
          .filter((result) => !result.exists)
          .map((result) => result.id),
      );
      if (missingCandidateIds.size === 0) {
        return;
      }

      // 非同期チェック中に未接続状態になった項目は除外しない（二重ガード）
      const missingIds = new Set(
        customItemsRef.current
          .filter((item) => {
            const id = getCustomItemId(item);
            if (!missingCandidateIds.has(id)) {
              return false;
            }
            return resolveCustomQuickAccessState(item, volumesRef.current)
              .isAvailable;
          })
          .map((item) => getCustomItemId(item)),
      );
      if (missingIds.size === 0) {
        return;
      }

      const nextItems = customItemsRef.current.filter(
        (item) => !missingIds.has(getCustomItemId(item)),
      );
      if (nextItems.length < customItemsRef.current.length) {
        commitCustomItems(nextItems);
      }
    },
    [commitCustomItems],
  );

  const isDefaultQuickAccessPath = useCallback(
    (rawPath: string): boolean => {
      const key = normalizeCompareKey(rawPath);
      return key.length > 0 && defaultPathSet.has(key);
    },
    [defaultPathSet],
  );

  const isCustomQuickAccessPath = useCallback(
    (rawPath: string): boolean => {
      const key = normalizeCompareKey(rawPath);
      if (key.length === 0) {
        return false;
      }
      return customItems.some((item) => {
        const resolved = resolveCustomQuickAccessState(item, volumes);
        return (
          resolved.isAvailable &&
          normalizeCompareKey(resolved.resolvedPath) === key
        );
      });
    },
    [customItems, volumes],
  );

  const quickAccessItems = useMemo<QuickAccessEntry[]>(() => {
    const defaults: QuickAccessEntry[] = defaultItems.map((item) => ({
      id: item.id,
      name: item.name,
      path: item.path,
      isCustom: false,
      isAvailable: true,
    }));
    const customs: QuickAccessEntry[] = customItems.map((item) => {
      const resolved = resolveCustomQuickAccessState(item, volumes);
      return {
        id: getCustomItemId(item),
        name: getBaseName(resolved.resolvedPath),
        path: resolved.resolvedPath,
        isCustom: true,
        isAvailable: resolved.isAvailable,
      };
    });
    return [...defaults, ...customs];
  }, [defaultItems, customItems, volumes]);

  return {
    quickAccessItems,
    initializeQuickAccess,
    addCustomQuickAccess,
    removeCustomQuickAccess,
    removeCustomQuickAccessById,
    syncTrashedPath,
    syncRenamedPath,
    pruneMissingCustomPaths,
    isDefaultQuickAccessPath,
    isCustomQuickAccessPath,
  };
}

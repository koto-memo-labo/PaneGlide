import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  AppIconTarget,
  getAppIconCacheVersion,
  getCachedAppIcon,
  requestAppIcons,
  subscribeAppIconCache,
} from "../utils/appIconCache";

/** 指定された .app エントリ群のネイティブアイコン URL を非同期取得・キャッシュ購読して返す */
export function useAppIcons(
  targets: readonly AppIconTarget[],
): ReadonlyMap<string, string> {
  const cacheVersion = useSyncExternalStore(
    subscribeAppIconCache,
    getAppIconCacheVersion,
  );

  const requestKey = useMemo(
    () =>
      targets
        .map((target) => `${target.path}:${target.modified ?? ""}`)
        .join("\n"),
    [targets],
  );

  useEffect(() => {
    if (targets.length === 0) {
      return;
    }
    requestAppIcons(targets);
  }, [requestKey, targets]);

  return useMemo(() => {
    const map = new Map<string, string>();
    if (targets.length === 0) {
      return map;
    }

    for (const target of targets) {
      const cached = getCachedAppIcon(target.path, target.modified);
      if (typeof cached === "string" && cached.length > 0) {
        map.set(target.path, cached);
      }
    }
    return map;
  }, [targets, cacheVersion]);
}

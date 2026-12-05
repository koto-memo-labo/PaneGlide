import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { VolumeInfo } from "../types/file";
import { normalizePath } from "../utils/path";

const VOLUMES_CHANGED_EVENT = "volumes-changed";

interface UseVolumesOptions {
  onVolumesUnmounted?: (unmountedPaths: string[]) => void | Promise<void>;
}

export type EjectVolumeResult =
  | { status: "succeeded" }
  | { status: "busy" }
  | { status: "failed"; error: string };

/** パス比較用に区切り正規化・NFC 正規化を揃える */
function normalizeVolumeKey(rawPath: string): string {
  return normalizePath(rawPath).normalize("NFC");
}

/** VolumeInfo 配列が内容を含めて完全に同一か判定する */
function areVolumeArraysEqual(prev: VolumeInfo[], next: VolumeInfo[]): boolean {
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.name !== b.name ||
      a.path !== b.path ||
      a.kind !== b.kind ||
      a.is_ejectable !== b.is_ejectable ||
      a.volume_uuid !== b.volume_uuid
    ) {
      return false;
    }
  }
  return true;
}

/** 外部ストレージ一覧の取得・リアルタイム監視・安全な取り出しを管理するフック */
export function useVolumes({ onVolumesUnmounted }: UseVolumesOptions = {}) {
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [volumesLoaded, setVolumesLoaded] = useState(false);
  const [ejectingPaths, setEjectingPaths] = useState<Set<string>>(
    () => new Set(),
  );

  const volumesRef = useRef<VolumeInfo[]>([]);
  volumesRef.current = volumes;
  const volumesLoadedRef = useRef(false);
  const hasInitializedRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const ejectingKeysRef = useRef<Set<string>>(new Set());
  const onVolumesUnmountedRef = useRef(onVolumesUnmounted);
  onVolumesUnmountedRef.current = onVolumesUnmounted;

  const refreshVolumes = useCallback(async () => {
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;

    try {
      const nextVolumes = await invoke<VolumeInfo[]>("list_volumes");
      if (fetchSeqRef.current !== seq) {
        return;
      }

      const prevVolumes = volumesRef.current;
      const wasInitialized = hasInitializedRef.current;
      hasInitializedRef.current = true;

      if (wasInitialized && prevVolumes.length > 0) {
        const nextKeySet = new Set(
          nextVolumes.map((volume) => normalizeVolumeKey(volume.path)),
        );
        const unmountedPaths: string[] = [];
        for (const prev of prevVolumes) {
          const prevKey = normalizeVolumeKey(prev.path);
          if (prevKey.length > 0 && !nextKeySet.has(prevKey)) {
            unmountedPaths.push(prev.path);
          }
        }

        if (unmountedPaths.length > 0) {
          void Promise.resolve(
            onVolumesUnmountedRef.current?.(unmountedPaths),
          ).catch(() => {});
        }
      }

      if (!areVolumeArraysEqual(prevVolumes, nextVolumes)) {
        volumesRef.current = nextVolumes;
        setVolumes(nextVolumes);
      }
    } catch {
      // 非 Tauri 環境や一時的な取得失敗時は既存状態を維持する
    } finally {
      if (!volumesLoadedRef.current) {
        volumesLoadedRef.current = true;
        setVolumesLoaded(true);
      }
    }
  }, []);

  useEffect(() => {
    void refreshVolumes();
  }, [refreshVolumes]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    const subscribe = async () => {
      try {
        const fn = await listen(VOLUMES_CHANGED_EVENT, () => {
          if (disposed) {
            return;
          }
          void refreshVolumes();
        });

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

    const handleWindowFocus = () => {
      void refreshVolumes();
    };
    window.addEventListener("focus", handleWindowFocus);

    return () => {
      disposed = true;
      window.removeEventListener("focus", handleWindowFocus);
      if (unlisten !== null) {
        unlisten();
        unlisten = null;
      }
    };
  }, [refreshVolumes]);

  const isVolumeEjecting = useCallback(
    (path: string): boolean => {
      const key = normalizeVolumeKey(path);
      return key.length > 0 && ejectingPaths.has(key);
    },
    [ejectingPaths],
  );

  const ejectVolume = useCallback(
    async (
      volume: VolumeInfo,
      beforeEject?: () => Promise<void>,
    ): Promise<EjectVolumeResult> => {
      const key = normalizeVolumeKey(volume.path);
      if (key.length === 0 || ejectingKeysRef.current.has(key)) {
        return { status: "busy" };
      }

      ejectingKeysRef.current.add(key);
      setEjectingPaths((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });

      try {
        if (beforeEject !== undefined) {
          await beforeEject();
        }
        await invoke("eject_volume", { path: volume.path });
        await refreshVolumes();
        return { status: "succeeded" };
      } catch (err) {
        return { status: "failed", error: String(err) };
      } finally {
        ejectingKeysRef.current.delete(key);
        setEjectingPaths((prev) => {
          if (!prev.has(key)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [refreshVolumes],
  );

  return {
    volumes,
    volumesLoaded,
    ejectingPaths,
    refreshVolumes,
    isVolumeEjecting,
    ejectVolume,
  };
}

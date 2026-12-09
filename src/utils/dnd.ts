import { DropTarget, DropTargetKind, SpringLoadedTabTarget } from "../types/dnd";
import { VolumeInfo } from "../types/file";
import { PaneId } from "../types/pane";
import {
  getBaseName,
  getParentDir,
  isSameOrDescendantPath,
  normalizePath,
} from "./path";

/** ドロップ先種別の文字列を型安全に検証する */
export function isDropTargetKind(value: string): value is DropTargetKind {
  return (
    value === "folderRow" ||
    value === "paneArea" ||
    value === "quickAccess" ||
    value === "volume" ||
    value === "treeRoot" ||
    value === "treeFolder"
  );
}

/** 対象パスが所属するボリュームルート（外部ボリューム一致時はそのマウントパス、それ以外は "/"）を解決する */
export function resolveVolumeRootPath(
  targetPath: string,
  volumes: VolumeInfo[],
): string {
  const normalizedTarget = normalizePath(targetPath).normalize("NFC");
  if (normalizedTarget.length === 0) {
    return "/";
  }

  let matchedRoot = "/";
  let matchedLen = 0;

  for (const volume of volumes) {
    const normalizedVol = normalizePath(volume.path).normalize("NFC");
    if (
      normalizedVol.length > matchedLen &&
      isSameOrDescendantPath(normalizedVol, normalizedTarget)
    ) {
      matchedRoot = normalizedVol;
      matchedLen = normalizedVol.length;
    }
  }

  return matchedRoot;
}

/** ドラッグ元パス群と転送先パスの間に異なるボリューム間の転送が含まれるか判定する */
export function isCrossVolumeTransfer(
  sourcePaths: string[],
  destPath: string,
  volumes: VolumeInfo[],
): boolean {
  if (sourcePaths.length === 0 || normalizePath(destPath).length === 0) {
    return false;
  }
  const destRoot = resolveVolumeRootPath(destPath, volumes);
  return sourcePaths.some(
    (sourcePath) => resolveVolumeRootPath(sourcePath, volumes) !== destRoot,
  );
}

/** 移動元の親ディレクトリと移動先ディレクトリが厳密に一致するか判定する */
export function isSameParentDir(sourcePath: string, destDir: string): boolean {
  const normalizedDest = normalizePath(destDir);
  if (normalizedDest.length === 0) {
    return false;
  }
  return getParentDir(sourcePath) === normalizedDest;
}

/** 指定座標の直下にある最前面のドロップ先要素を検出する */
export function findDropTargetAtPoint(
  clientX: number,
  clientY: number,
): DropTarget | null {
  const elements = document.elementsFromPoint(clientX, clientY);
  const visited = new Set<Element>();

  for (const element of elements) {
    let current: Element | null = element;
    while (current !== null) {
      if (visited.has(current)) {
        break;
      }
      visited.add(current);

      if (current instanceof HTMLElement) {
        if (current.dataset.dropIgnore === "true") {
          return null;
        }
        const {
          dropTargetPath,
          dropTargetKind,
          dropTargetKey,
          dropTargetPaneId,
          dropTargetLabel,
        } = current.dataset;
        if (
          dropTargetPath !== undefined &&
          dropTargetPath.length > 0 &&
          dropTargetKind !== undefined &&
          isDropTargetKind(dropTargetKind) &&
          dropTargetKey !== undefined &&
          dropTargetKey.length > 0
        ) {
          const paneId: PaneId | undefined =
            dropTargetPaneId === "left" || dropTargetPaneId === "right"
              ? dropTargetPaneId
              : undefined;
          const label =
            dropTargetLabel !== undefined && dropTargetLabel.length > 0
              ? dropTargetLabel
              : undefined;
          return {
            key: dropTargetKey,
            kind: dropTargetKind,
            path: dropTargetPath,
            paneId,
            label,
          };
        }
      }

      current = current.parentElement;
    }
  }
  return null;
}

/** 外部アプリからのドロップ先が有効か判定する（自己および配下へのドロップは抑止） */
export function isValidExternalDropTarget(
  paths: string[],
  target: DropTarget,
): boolean {
  if (paths.length === 0 || normalizePath(target.path).length === 0) {
    return false;
  }
  if (
    paths.some((sourcePath) => isSameOrDescendantPath(sourcePath, target.path))
  ) {
    return false;
  }
  return true;
}

/** ドロップ先の表示用フォルダ名を解決する */
export function resolveDropTargetLabel(
  target: DropTarget,
  homePath: string,
): string {
  if (target.label !== undefined && target.label.length > 0) {
    return target.label;
  }
  const normalizedTarget = normalizePath(target.path);
  if (normalizedTarget === "/") {
    return "Macintosh HD";
  }
  const normalizedHome = normalizePath(homePath);
  if (normalizedHome.length > 0 && normalizedTarget === normalizedHome) {
    return "ホーム";
  }
  return getBaseName(normalizedTarget);
}

/** 指定座標の直下にある最前面の非アクティブタブ（スプリングロード切替対象）を検出する */
export function findSpringLoadedTabAtPoint(
  clientX: number,
  clientY: number,
): SpringLoadedTabTarget | null {
  const elements = document.elementsFromPoint(clientX, clientY);
  const visited = new Set<Element>();

  for (const element of elements) {
    let current: Element | null = element;
    while (current !== null) {
      if (visited.has(current)) {
        break;
      }
      visited.add(current);

      if (current instanceof HTMLElement) {
        if (current.dataset.tabSwitchIgnore === "true") {
          return null;
        }
        const { tabSwitchPaneId, tabSwitchTabId, tabSwitchActive } =
          current.dataset;
        if (
          (tabSwitchPaneId === "left" || tabSwitchPaneId === "right") &&
          tabSwitchTabId !== undefined &&
          tabSwitchTabId.length > 0
        ) {
          if (tabSwitchActive === "true") {
            return null;
          }
          return {
            paneId: tabSwitchPaneId,
            tabId: tabSwitchTabId,
          };
        }
      }

      current = current.parentElement;
    }
  }

  return null;
}

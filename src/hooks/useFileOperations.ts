import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  BatchTrashResult,
  BeginSelfOperation,
  ClipboardItem,
  ClipboardState,
  ConflictAction,
  ConflictPromptState,
  ConflictResolution,
  ExternalClipboardState,
  FileEntry,
  OsClipboardFiles,
  ToastVariant,
  TransferEntriesResult,
  TransferMode,
  TransferOutcome,
  UndoAction,
} from "../types/file";
import {
  PaneController,
  PaneId,
  RefreshAfterOperationOptions,
  TransferEntriesOptions,
} from "../types/pane";
import { resolveFallbackParentDir } from "../utils/directory";
import {
  getBaseName,
  getParentDir,
  isSameOrDescendantPath,
  normalizePath,
  replacePathPrefix,
} from "../utils/path";

interface UseFileOperationsOptions {
  activePaneId: PaneId;
  homePath: string;
  getPane: (paneId: PaneId) => PaneController;
  refreshAfterFileOperation: (
    targetPaneId: PaneId,
    nextSelectedPaths?: string[],
    extraTreePaths?: string[],
    options?: RefreshAfterOperationOptions,
  ) => Promise<void>;
  onPathRenamed: (oldPath: string, newPath: string) => void;
  onPathTrashed: (trashedPath: string, fallbackPath: string) => void;
  beginSelfOperation?: BeginSelfOperation;
  onError: (message: string | null) => void;
  showToast: (
    message: string,
    variant?: ToastVariant,
    durationMs?: number,
  ) => void;
}

/** ファイル操作（コピー・切り取り・貼り付け・リネーム・新規フォルダ・ゴミ箱移動）を管理するフック */
export function useFileOperations({
  activePaneId,
  homePath,
  getPane,
  refreshAfterFileOperation,
  onPathRenamed,
  onPathTrashed,
  beginSelfOperation,
  onError,
  showToast,
}: UseFileOperationsOptions) {
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [externalClipboard, setExternalClipboard] =
    useState<ExternalClipboardState | null>(null);
  const [conflictPrompt, setConflictPrompt] =
    useState<ConflictPromptState | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);

  const clipboardRef = useRef<ClipboardState | null>(null);
  const externalClipboardRef = useRef<ExternalClipboardState | null>(null);
  const lastKnownChangeCountRef = useRef<number | null>(null);
  const clipboardOpSeqRef = useRef(0);
  const pendingClipboardWriteRef = useRef<Promise<void> | null>(null);
  const isTransferringRef = useRef(false);
  const isUndoingRef = useRef(false);
  const lastUndoActionRef = useRef<UndoAction | null>(null);
  const beginSelfOperationRef = useRef(beginSelfOperation);
  beginSelfOperationRef.current = beginSelfOperation;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const conflictResolverRef = useRef<
    ((resolution: ConflictResolution) => void) | null
  >(null);

  const recordUndoAction = useCallback((action: UndoAction | null) => {
    lastUndoActionRef.current = action;
  }, []);

  const playSystemBeep = useCallback(() => {
    void invoke("play_system_beep").catch(() => {});
  }, []);

  const setInternalClipboard = useCallback((next: ClipboardState | null) => {
    clipboardRef.current = next;
    setClipboard(next);
  }, []);

  const setExternalClipboardState = useCallback(
    (next: ExternalClipboardState | null) => {
      externalClipboardRef.current = next;
      setExternalClipboard(next);
    },
    [],
  );

  const syncOsClipboard = useCallback(async (): Promise<{
    clipboard: ClipboardState | null;
    externalClipboard: ExternalClipboardState | null;
  }> => {
    const pending = pendingClipboardWriteRef.current;
    if (pending !== null) {
      await pending;
    }

    const seq = clipboardOpSeqRef.current;
    try {
      const osData = await invoke<OsClipboardFiles>(
        "read_files_from_clipboard",
      );

      if (clipboardOpSeqRef.current !== seq) {
        return {
          clipboard: clipboardRef.current,
          externalClipboard: externalClipboardRef.current,
        };
      }

      if (
        lastKnownChangeCountRef.current === null ||
        osData.change_count !== lastKnownChangeCountRef.current
      ) {
        lastKnownChangeCountRef.current = osData.change_count;
        if (osData.paths.length > 0) {
          const nextExternal: ExternalClipboardState = {
            paths: osData.paths,
            changeCount: osData.change_count,
          };
          setInternalClipboard(null);
          setExternalClipboardState(nextExternal);
          return {
            clipboard: null,
            externalClipboard: nextExternal,
          };
        }

        setInternalClipboard(null);
        setExternalClipboardState(null);
        return {
          clipboard: null,
          externalClipboard: null,
        };
      }

      return {
        clipboard: clipboardRef.current,
        externalClipboard: externalClipboardRef.current,
      };
    } catch (err) {
      onError(`OS クリップボードの読み取りに失敗しました: ${String(err)}`);
      return {
        clipboard: clipboardRef.current,
        externalClipboard: externalClipboardRef.current,
      };
    }
  }, [onError, setExternalClipboardState, setInternalClipboard]);

  useEffect(() => {
    void syncOsClipboard();
  }, [syncOsClipboard]);

  useEffect(() => {
    return () => {
      const resolver = conflictResolverRef.current;
      conflictResolverRef.current = null;
      if (resolver !== null) {
        resolver({ action: "cancel", applyToAll: false });
      }
    };
  }, []);

  const resolveConflict = useCallback((resolution: ConflictResolution) => {
    const resolver = conflictResolverRef.current;
    conflictResolverRef.current = null;
    setConflictPrompt(null);
    if (resolver !== null) {
      resolver(resolution);
    }
  }, []);

  const askConflictResolution = useCallback(
    (prompt: ConflictPromptState): Promise<ConflictResolution> =>
      new Promise((resolve) => {
        conflictResolverRef.current = resolve;
        setConflictPrompt(prompt);
      }),
    [],
  );

  const copyItems = useCallback(
    (items: ClipboardItem[]) => {
      if (items.length === 0) {
        return;
      }
      onError(null);
      const copiedItems = items.map((item) => ({
        path: item.path,
        name: item.name,
        isDir: item.isDir,
      }));
      setInternalClipboard({
        mode: "copy",
        items: copiedItems,
      });
      setExternalClipboardState(null);

      clipboardOpSeqRef.current += 1;
      const seq = clipboardOpSeqRef.current;
      const paths = copiedItems.map((item) => item.path);
      const writePromise = (async () => {
        try {
          const nextChangeCount = await invoke<number>(
            "write_files_to_clipboard",
            { paths },
          );
          if (clipboardOpSeqRef.current === seq) {
            lastKnownChangeCountRef.current = nextChangeCount;
          }
        } catch (err) {
          onError(`OS クリップボードへの書き込みに失敗しました: ${String(err)}`);
        } finally {
          if (clipboardOpSeqRef.current === seq) {
            pendingClipboardWriteRef.current = null;
          }
        }
      })();
      pendingClipboardWriteRef.current = writePromise;
    },
    [onError, setExternalClipboardState, setInternalClipboard],
  );

  const cutItems = useCallback(
    (items: ClipboardItem[]) => {
      if (items.length === 0) {
        return;
      }
      onError(null);
      const cutTargetItems = items.map((item) => ({
        path: item.path,
        name: item.name,
        isDir: item.isDir,
      }));
      setInternalClipboard({
        mode: "cut",
        items: cutTargetItems,
      });
      setExternalClipboardState(null);

      // 切り取りはアプリ内専用とし、外部アプリへの誤ペースト防止のため OS クリップボードをクリアしてクリア後の changeCount を基準値として記録する
      clipboardOpSeqRef.current += 1;
      const seq = clipboardOpSeqRef.current;
      const clearPromise = (async () => {
        try {
          const nextChangeCount = await invoke<number>("clear_os_clipboard");
          if (clipboardOpSeqRef.current === seq) {
            lastKnownChangeCountRef.current = nextChangeCount;
          }
        } catch (err) {
          onError(`OS クリップボードのクリアに失敗しました: ${String(err)}`);
        } finally {
          if (clipboardOpSeqRef.current === seq) {
            pendingClipboardWriteRef.current = null;
          }
        }
      })();
      pendingClipboardWriteRef.current = clearPromise;
    },
    [onError, setExternalClipboardState, setInternalClipboard],
  );

  const copySelected = useCallback(
    (paneId: PaneId = activePaneId) => {
      const { selectedEntries } = getPane(paneId);
      if (selectedEntries.length === 0) {
        return;
      }
      copyItems(
        selectedEntries.map((entry) => ({
          path: entry.path,
          name: entry.name,
          isDir: entry.is_dir,
        })),
      );
    },
    [activePaneId, getPane, copyItems],
  );

  const cutSelected = useCallback(
    (paneId: PaneId = activePaneId) => {
      const { selectedEntries } = getPane(paneId);
      if (selectedEntries.length === 0) {
        return;
      }
      cutItems(
        selectedEntries.map((entry) => ({
          path: entry.path,
          name: entry.name,
          isDir: entry.is_dir,
        })),
      );
    },
    [activePaneId, getPane, cutItems],
  );

  const clearClipboard = useCallback(() => {
    // Esc 解除時は OS クリップボード自体を破壊せず、現在の changeCount を基準値として維持する
    if (externalClipboardRef.current !== null) {
      lastKnownChangeCountRef.current = externalClipboardRef.current.changeCount;
    }
    setInternalClipboard(null);
    setExternalClipboardState(null);
  }, [setExternalClipboardState, setInternalClipboard]);

  const updateClipboardForRenamedPath = useCallback(
    (oldPath: string, newPath: string) => {
      const prev = clipboardRef.current;
      if (prev === null) {
        return;
      }
      const normalizedOld = normalizePath(oldPath);
      const nextBaseName = getBaseName(newPath);
      let updated = false;
      const nextItems = prev.items.map((item) => {
        if (!isSameOrDescendantPath(normalizedOld, item.path)) {
          return item;
        }
        updated = true;
        const nextItemPath = replacePathPrefix(
          item.path,
          normalizedOld,
          newPath,
        );
        const isExactTarget = normalizePath(item.path) === normalizedOld;
        return {
          ...item,
          path: nextItemPath,
          name: isExactTarget ? nextBaseName : item.name,
        };
      });
      if (updated) {
        setInternalClipboard({ ...prev, items: nextItems });
      }
    },
    [setInternalClipboard],
  );

  const removeClipboardDescendantPaths = useCallback(
    (targetPaths: string[]) => {
      if (targetPaths.length === 0) {
        return;
      }
      const prev = clipboardRef.current;
      if (prev === null) {
        return;
      }
      const remaining = prev.items.filter(
        (item) =>
          !targetPaths.some((targetPath) =>
            isSameOrDescendantPath(targetPath, item.path),
          ),
      );
      if (remaining.length === prev.items.length) {
        return;
      }
      setInternalClipboard(
        remaining.length === 0 ? null : { ...prev, items: remaining },
      );
    },
    [setInternalClipboard],
  );

  const syncRemovedPathsInClipboard = useCallback(
    (removedPaths: string[]) => {
      if (removedPaths.length === 0) {
        return;
      }
      removeClipboardDescendantPaths(removedPaths);

      const prevExternal = externalClipboardRef.current;
      if (prevExternal === null) {
        return;
      }
      const remaining = prevExternal.paths.filter(
        (itemPath) =>
          !removedPaths.some((removedPath) =>
            isSameOrDescendantPath(removedPath, itemPath),
          ),
      );
      if (remaining.length === prevExternal.paths.length) {
        return;
      }
      setExternalClipboardState(
        remaining.length === 0
          ? null
          : { ...prevExternal, paths: remaining },
      );
    },
    [removeClipboardDescendantPaths, setExternalClipboardState],
  );

  const transferEntries = useCallback(
    async ({
      sourcePaths,
      destDir,
      mode,
      targetPaneId = activePaneId,
      sourceIsDirMap,
    }: TransferEntriesOptions): Promise<TransferEntriesResult | null> => {
      if (
        isTransferringRef.current ||
        sourcePaths.length === 0 ||
        destDir.length === 0
      ) {
        return null;
      }

      isTransferringRef.current = true;
      onError(null);
      const initialSelfOpDirs =
        mode === "move"
          ? [destDir, ...sourcePaths.map((sourcePath) => getParentDir(sourcePath))]
          : [destDir];
      const selfOp = beginSelfOperationRef.current?.(initialSelfOpDirs);

      const command = mode === "copy" ? "copy_entry" : "move_entry";
      const succeededDestPaths: string[] = [];
      const movedPairs: Array<{ oldPath: string; newPath: string }> = [];
      const nonOverwrittenMoveItems: Array<{
        fromPath: string;
        toPath: string;
        isDir: boolean;
      }> = [];
      const nonOverwrittenCopiedPaths: string[] = [];
      let hadOverwrittenItems = false;
      const affectedDirs = new Set<string>([destDir]);
      const errors: string[] = [];
      let applyAllAction: "overwrite" | "skip" | null = null;
      let cancelled = false;

      try {
        for (let index = 0; index < sourcePaths.length; index += 1) {
          const sourcePath = sourcePaths[index];
          const remainingCount = sourcePaths.length - 1 - index;

          try {
            const outcome = await invoke<TransferOutcome>(command, {
              sourcePath,
              destDir,
              overwrite: false,
            });

            if (outcome.status === "completed") {
              succeededDestPaths.push(outcome.dest_path);
              if (mode === "move") {
                const sourceParent = getParentDir(sourcePath);
                selfOp?.addDirs([sourceParent, outcome.dest_path]);
                affectedDirs.add(sourceParent);
                affectedDirs.add(outcome.dest_path);
                movedPairs.push({
                  oldPath: sourcePath,
                  newPath: outcome.dest_path,
                });
                nonOverwrittenMoveItems.push({
                  fromPath: sourcePath,
                  toPath: outcome.dest_path,
                  isDir: sourceIsDirMap?.[sourcePath] ?? false,
                });
              } else {
                nonOverwrittenCopiedPaths.push(outcome.dest_path);
              }
              continue;
            }

            if (outcome.status === "skipped_same_dir") {
              continue;
            }

            const involvesDir = outcome.source_is_dir || outcome.dest_is_dir;
            let chosenAction: ConflictAction;

            if (applyAllAction === "skip") {
              chosenAction = "skip";
            } else if (applyAllAction === "overwrite" && !involvesDir) {
              chosenAction = "overwrite";
            } else {
              const resolution = await askConflictResolution({
                mode,
                name: outcome.name,
                destPath: outcome.dest_path,
                sourceIsDir: outcome.source_is_dir,
                destIsDir: outcome.dest_is_dir,
                remainingCount,
              });
              chosenAction = resolution.action;

              if (
                resolution.applyToAll &&
                (chosenAction === "skip" ||
                  (!involvesDir && chosenAction === "overwrite"))
              ) {
                applyAllAction = chosenAction;
              }
            }

            if (chosenAction === "cancel") {
              cancelled = true;
              break;
            }

            if (chosenAction === "skip") {
              continue;
            }

            if (!involvesDir) {
              const overwriteOutcome = await invoke<TransferOutcome>(command, {
                sourcePath,
                destDir,
                overwrite: true,
              });
              if (overwriteOutcome.status === "completed") {
                succeededDestPaths.push(overwriteOutcome.dest_path);
                hadOverwrittenItems = true;
                if (mode === "move") {
                  const sourceParent = getParentDir(sourcePath);
                  selfOp?.addDirs([sourceParent, overwriteOutcome.dest_path]);
                  affectedDirs.add(sourceParent);
                  affectedDirs.add(overwriteOutcome.dest_path);
                  movedPairs.push({
                    oldPath: sourcePath,
                    newPath: overwriteOutcome.dest_path,
                  });
                }
              }
            }
          } catch (err) {
            errors.push(`${getBaseName(sourcePath)}: ${String(err)}`);
          }
        }

        if (mode === "move") {
          if (nonOverwrittenMoveItems.length > 0) {
            recordUndoAction({
              kind: "move",
              items: nonOverwrittenMoveItems,
              hadOverwrittenItems,
            });
          } else if (hadOverwrittenItems) {
            recordUndoAction({
              kind: "unsupported",
              reason: "overwrite",
            });
          }
        } else if (nonOverwrittenCopiedPaths.length > 0) {
          recordUndoAction({
            kind: "copy",
            createdPaths: nonOverwrittenCopiedPaths,
            destDir,
            hadOverwrittenItems,
          });
        } else if (hadOverwrittenItems) {
          recordUndoAction({
            kind: "unsupported",
            reason: "overwrite",
          });
        }

        if (movedPairs.length > 0) {
          for (const { oldPath, newPath } of movedPairs) {
            updateClipboardForRenamedPath(oldPath, newPath);
            onPathRenamed(oldPath, newPath);
          }
        }

        const affectedDirList = Array.from(affectedDirs);
        const shouldSelectTransferred =
          normalizePath(getPane(targetPaneId).currentPath) ===
            normalizePath(destDir) && succeededDestPaths.length > 0;

        await refreshAfterFileOperation(
          targetPaneId,
          shouldSelectTransferred ? succeededDestPaths : undefined,
          affectedDirList,
          mode === "copy"
            ? { onlyMatchingDir: destDir, prioritizePaneRefresh: true }
            : undefined,
        );

        if (errors.length > 0) {
          onError(errors.join(" / "));
        }

        return {
          succeededDestPaths,
          affectedDirs: affectedDirList,
          errors,
          cancelled,
        };
      } finally {
        selfOp?.end();
        isTransferringRef.current = false;
      }
    },
    [
      activePaneId,
      getPane,
      askConflictResolution,
      recordUndoAction,
      updateClipboardForRenamedPath,
      onPathRenamed,
      refreshAfterFileOperation,
      onError,
    ],
  );

  const pasteToDirectory = useCallback(
    async (destDir: string, targetPaneId: PaneId = activePaneId) => {
      if (destDir.length === 0) {
        return;
      }

      const latest = await syncOsClipboard();

      if (latest.clipboard !== null && latest.clipboard.items.length > 0) {
        const clipboardMode = latest.clipboard.mode;
        const transferMode: TransferMode =
          clipboardMode === "copy" ? "copy" : "move";
        const sourcePaths = latest.clipboard.items.map((item) => item.path);
        const sourceIsDirMap = Object.fromEntries(
          latest.clipboard.items.map((item) => [item.path, item.isDir]),
        );

        const result = await transferEntries({
          sourcePaths,
          destDir,
          mode: transferMode,
          targetPaneId,
          sourceIsDirMap,
        });

        if (result === null) {
          return;
        }

        if (clipboardMode === "cut") {
          const current = clipboardRef.current;
          if (current !== null && current.mode === "cut") {
            setInternalClipboard(null);
          }
        }
        return;
      }

      if (
        latest.externalClipboard !== null &&
        latest.externalClipboard.paths.length > 0
      ) {
        await transferEntries({
          sourcePaths: latest.externalClipboard.paths,
          destDir,
          mode: "copy",
          targetPaneId,
        });
      }
    },
    [activePaneId, setInternalClipboard, syncOsClipboard, transferEntries],
  );

  const paste = useCallback(
    async (paneId: PaneId = activePaneId) => {
      const targetDir = getPane(paneId).currentPath;
      await pasteToDirectory(targetDir, paneId);
    },
    [activePaneId, getPane, pasteToDirectory],
  );

  const commitRename = useCallback(
    async (paneId: PaneId, targetPath: string, newName: string) => {
      const targetPane = getPane(paneId);
      const isDir =
        targetPane.visibleEntries.find((entry) => entry.path === targetPath)
          ?.is_dir ?? false;
      targetPane.cancelRename();

      const trimmed = newName.trim();
      const currentName = getBaseName(targetPath);
      if (trimmed.length === 0 || trimmed === currentName) {
        return;
      }

      onError(null);
      const parentDir = getParentDir(targetPath);
      const selfOp = beginSelfOperationRef.current?.([parentDir, targetPath]);
      try {
        const renamedPath = await invoke<string>("rename_entry", {
          path: targetPath,
          newName: trimmed,
        });
        selfOp?.addDirs([renamedPath]);
        recordUndoAction({
          kind: "rename",
          fromPath: targetPath,
          toPath: renamedPath,
          isDir,
        });

        updateClipboardForRenamedPath(targetPath, renamedPath);
        onPathRenamed(targetPath, renamedPath);

        await refreshAfterFileOperation(
          paneId,
          [renamedPath],
          [parentDir, renamedPath],
        );
      } catch (err) {
        onError(String(err));
      } finally {
        selfOp?.end();
      }
    },
    [
      getPane,
      recordUndoAction,
      updateClipboardForRenamedPath,
      onPathRenamed,
      refreshAfterFileOperation,
      onError,
    ],
  );

  const createFolderInDirectory = useCallback(
    async (parentDir: string): Promise<string | null> => {
      const normalizedParent = normalizePath(parentDir);
      if (normalizedParent.length === 0 || normalizedParent === "/") {
        return null;
      }

      onError(null);
      try {
        const createdPath = await invoke<string>("create_folder", {
          parentDir,
          name: null,
        });
        recordUndoAction({
          kind: "create",
          createdPath,
          isDir: true,
        });
        return createdPath;
      } catch (err) {
        onError(String(err));
        return null;
      }
    },
    [onError, recordUndoAction],
  );

  const renameFolderFromSidebar = useCallback(
    async (targetPath: string, newName: string) => {
      const parentDir = getParentDir(targetPath);
      const trimmed = newName.trim();
      const currentName = getBaseName(targetPath);

      if (trimmed.length === 0 || trimmed === currentName) {
        await refreshAfterFileOperation(activePaneId, undefined, [parentDir]);
        return;
      }

      onError(null);
      const selfOp = beginSelfOperationRef.current?.([parentDir, targetPath]);
      try {
        const renamedPath = await invoke<string>("rename_entry", {
          path: targetPath,
          newName: trimmed,
        });
        selfOp?.addDirs([renamedPath]);
        recordUndoAction({
          kind: "rename",
          fromPath: targetPath,
          toPath: renamedPath,
          isDir: true,
        });

        updateClipboardForRenamedPath(targetPath, renamedPath);
        onPathRenamed(targetPath, renamedPath);

        await refreshAfterFileOperation(activePaneId, undefined, [
          parentDir,
          renamedPath,
        ]);
      } catch (err) {
        onError(String(err));
        await refreshAfterFileOperation(activePaneId, undefined, [parentDir]);
      } finally {
        selfOp?.end();
      }
    },
    [
      activePaneId,
      recordUndoAction,
      updateClipboardForRenamedPath,
      onPathRenamed,
      refreshAfterFileOperation,
      onError,
    ],
  );

  const trashFolderFromSidebar = useCallback(
    async (targetPath: string) => {
      const normalized = normalizePath(targetPath);
      if (
        normalized.length === 0 ||
        normalized === "/" ||
        (homePath.length > 0 && normalized === normalizePath(homePath))
      ) {
        return;
      }

      onError(null);
      const parentDir = getParentDir(targetPath);
      const selfOp = beginSelfOperationRef.current?.([parentDir, targetPath]);
      try {
        try {
          await invoke("move_to_trash", { path: targetPath });
        } catch (err) {
          onError(String(err));
          return;
        }

        recordUndoAction({ kind: "unsupported", reason: "trash" });
        removeClipboardDescendantPaths([targetPath]);
        const fallbackPath = await resolveFallbackParentDir(
          targetPath,
          homePath,
        );
        selfOp?.addDirs([fallbackPath]);
        onPathTrashed(targetPath, fallbackPath);

        await refreshAfterFileOperation(activePaneId, undefined, [
          parentDir,
          fallbackPath,
        ]);
      } finally {
        selfOp?.end();
      }
    },
    [
      activePaneId,
      homePath,
      recordUndoAction,
      removeClipboardDescendantPaths,
      onPathTrashed,
      refreshAfterFileOperation,
      onError,
    ],
  );

  const createNewFolder = useCallback(
    async (paneId: PaneId = activePaneId) => {
      const targetPane = getPane(paneId);
      const targetDir = targetPane.currentPath;
      if (targetDir.length === 0) {
        return;
      }

      onError(null);
      const selfOp = beginSelfOperationRef.current?.([targetDir]);
      try {
        const createdPath = await invoke<string>("create_folder", {
          parentDir: targetDir,
          name: null,
        });
        recordUndoAction({
          kind: "create",
          createdPath,
          isDir: true,
        });

        await refreshAfterFileOperation(paneId, [createdPath], [targetDir]);
        getPane(paneId).startRenamePath(createdPath);
      } catch (err) {
        onError(String(err));
      } finally {
        selfOp?.end();
      }
    },
    [activePaneId, getPane, recordUndoAction, refreshAfterFileOperation, onError],
  );

  const createNewTextFile = useCallback(
    async (paneId: PaneId = activePaneId) => {
      const targetPane = getPane(paneId);
      const targetDir = targetPane.currentPath;
      if (targetDir.length === 0) {
        return;
      }

      onError(null);
      const selfOp = beginSelfOperationRef.current?.([targetDir]);
      try {
        const createdPath = await invoke<string>("create_text_file", {
          parentDir: targetDir,
          name: null,
        });
        recordUndoAction({
          kind: "create",
          createdPath,
          isDir: false,
        });

        await refreshAfterFileOperation(paneId, [createdPath], [], {
          onlyMatchingDir: targetDir,
        });
        getPane(paneId).startRenamePath(createdPath);
      } catch (err) {
        onError(String(err));
      } finally {
        selfOp?.end();
      }
    },
    [activePaneId, getPane, recordUndoAction, refreshAfterFileOperation, onError],
  );

  const syncTrashedDirsAndCollectTreePaths = useCallback(
    async (
      dirPaths: string[],
      initialTreePaths: string[],
      selfOp?: ReturnType<BeginSelfOperation>,
    ): Promise<string[]> => {
      const extraTreePaths = new Set<string>(initialTreePaths);
      if (dirPaths.length === 0) {
        return Array.from(extraTreePaths);
      }
      const fallbackByParent = new Map<string, string>();
      for (const dirPath of dirPaths) {
        const parentDir = getParentDir(dirPath);
        let fallbackPath = fallbackByParent.get(parentDir);
        if (fallbackPath === undefined) {
          fallbackPath = await resolveFallbackParentDir(dirPath, homePath);
          fallbackByParent.set(parentDir, fallbackPath);
        }
        selfOp?.addDirs([fallbackPath]);
        onPathTrashed(dirPath, fallbackPath);
        extraTreePaths.add(parentDir);
        extraTreePaths.add(fallbackPath);
      }
      return Array.from(extraTreePaths);
    },
    [homePath, onPathTrashed],
  );

  const trashSelected = useCallback(
    async (paneId: PaneId = activePaneId) => {
      const targetPane = getPane(paneId);
      const targetEntries = targetPane.selectedEntries;
      const targetDir = targetPane.currentPath;
      if (targetEntries.length === 0) {
        return;
      }

      const entryByPath = new Map<string, FileEntry>();
      for (const entry of targetEntries) {
        entryByPath.set(entry.path, entry);
      }

      onError(null);
      const selfOp = beginSelfOperationRef.current?.([
        targetDir,
        ...targetEntries
          .filter((entry) => entry.is_dir)
          .map((entry) => entry.path),
      ]);
      try {
        let batchResult: BatchTrashResult;
        try {
          batchResult = await invoke<BatchTrashResult>("move_to_trash_batch", {
            paths: targetEntries.map((entry) => entry.path),
          });
        } catch (err) {
          onError(String(err));
          return;
        }

        const { trashed_paths: trashedPaths, failed } = batchResult;
        const trashedDirPaths = trashedPaths.filter(
          (path) => entryByPath.get(path)?.is_dir === true,
        );

        if (trashedPaths.length > 0) {
          recordUndoAction({ kind: "unsupported", reason: "trash" });
          syncRemovedPathsInClipboard(trashedPaths);
        }

        const extraTreePaths = await syncTrashedDirsAndCollectTreePaths(
          trashedDirPaths,
          [targetDir],
          selfOp,
        );

        await refreshAfterFileOperation(paneId, [], extraTreePaths);

        if (failed.length > 0) {
          const errors = failed.map((item) => {
            const label =
              entryByPath.get(item.path)?.name ?? getBaseName(item.path);
            return `${label}: ${item.error}`;
          });
          onError(errors.join(" / "));
        }
      } finally {
        selfOp?.end();
      }
    },
    [
      activePaneId,
      getPane,
      recordUndoAction,
      syncRemovedPathsInClipboard,
      syncTrashedDirsAndCollectTreePaths,
      refreshAfterFileOperation,
      onError,
    ],
  );

  const undoLastAction = useCallback(async () => {
    if (isUndoingRef.current || isTransferringRef.current) {
      return;
    }
    const action = lastUndoActionRef.current;
    if (action === null) {
      return;
    }
    recordUndoAction(null);

    if (action.kind === "unsupported") {
      if (action.reason === "trash") {
        showToastRef.current(
          "ゴミ箱へ移動した項目は元に戻せません。Finder のゴミ箱から戻してください",
          "warning",
        );
      } else {
        showToastRef.current(
          "上書きを伴う操作は元に戻せません。上書きされたファイルは Finder のゴミ箱から戻してください",
          "warning",
        );
      }
      playSystemBeep();
      return;
    }

    isUndoingRef.current = true;
    setIsUndoing(true);
    onError(null);
    let selfOp: ReturnType<BeginSelfOperation> | undefined;

    try {
      if (action.kind === "rename") {
        const originalName = getBaseName(action.fromPath);
        const parentDir = getParentDir(action.toPath);
        selfOp = beginSelfOperationRef.current?.([
          parentDir,
          action.toPath,
          action.fromPath,
        ]);

        try {
          const restoredPath = await invoke<string>("rename_entry", {
            path: action.toPath,
            newName: originalName,
          });
          selfOp?.addDirs([restoredPath]);

          updateClipboardForRenamedPath(action.toPath, restoredPath);
          onPathRenamed(action.toPath, restoredPath);

          const shouldSelect =
            normalizePath(getPane(activePaneId).currentPath) ===
            normalizePath(parentDir);
          await refreshAfterFileOperation(
            activePaneId,
            shouldSelect ? [restoredPath] : undefined,
            [parentDir, restoredPath],
          );
          showToastRef.current(
            `「${originalName}」の名前の変更を元に戻しました`,
            "info",
          );
        } catch (err) {
          showToastRef.current(
            `名前の変更を元に戻せませんでした: ${String(err)}`,
            "warning",
          );
          playSystemBeep();
        }
        return;
      }

      if (action.kind === "move") {
        const initialDirs = new Set<string>();
        for (const item of action.items) {
          initialDirs.add(getParentDir(item.fromPath));
          initialDirs.add(getParentDir(item.toPath));
        }
        selfOp = beginSelfOperationRef.current?.(Array.from(initialDirs));

        const restoredPairs: Array<{ oldPath: string; newPath: string }> = [];
        const restoredPaths: string[] = [];
        const affectedDirs = new Set<string>(initialDirs);
        let conflictCount = 0;
        const failedReasons: string[] = [];

        for (const item of action.items) {
          const destParentDir = getParentDir(item.fromPath);
          const currentParentDir = getParentDir(item.toPath);
          try {
            const outcome = await invoke<TransferOutcome>("move_entry", {
              sourcePath: item.toPath,
              destDir: destParentDir,
              overwrite: false,
            });
            if (outcome.status === "completed") {
              restoredPairs.push({
                oldPath: item.toPath,
                newPath: outcome.dest_path,
              });
              restoredPaths.push(outcome.dest_path);
              selfOp?.addDirs([
                currentParentDir,
                destParentDir,
                outcome.dest_path,
              ]);
              affectedDirs.add(outcome.dest_path);
            } else if (outcome.status === "conflict") {
              conflictCount += 1;
              failedReasons.push(
                `${outcome.name}: 戻し先に同名の項目が既に存在します`,
              );
            } else {
              failedReasons.push(
                `${getBaseName(item.fromPath)}: 元の場所に既に存在します`,
              );
            }
          } catch (err) {
            failedReasons.push(`${getBaseName(item.fromPath)}: ${String(err)}`);
          }
        }

        if (restoredPairs.length > 0) {
          for (const { oldPath, newPath } of restoredPairs) {
            updateClipboardForRenamedPath(oldPath, newPath);
            onPathRenamed(oldPath, newPath);
          }

          const activeDir = normalizePath(getPane(activePaneId).currentPath);
          const matchingRestoredPaths = restoredPaths.filter(
            (restoredPath) =>
              normalizePath(getParentDir(restoredPath)) === activeDir,
          );
          await refreshAfterFileOperation(
            activePaneId,
            matchingRestoredPaths.length > 0
              ? matchingRestoredPaths
              : undefined,
            Array.from(affectedDirs),
          );
        }

        const totalCount = action.items.length;
        const succeededCount = restoredPairs.length;

        if (succeededCount === totalCount) {
          if (action.hadOverwrittenItems) {
            showToastRef.current(
              `${succeededCount} 件の移動を元に戻しました（上書きした項目は対象外のため、Finder のゴミ箱から戻してください）`,
              "warning",
            );
          } else if (succeededCount === 1) {
            showToastRef.current(
              `「${getBaseName(action.items[0].fromPath)}」の移動を元に戻しました`,
              "info",
            );
          } else {
            showToastRef.current(
              `${succeededCount} 件の移動を元に戻しました`,
              "info",
            );
          }
          return;
        }

        if (succeededCount > 0) {
          const failedCount = totalCount - succeededCount;
          const failureDetail =
            conflictCount === failedCount
              ? `${failedCount} 件は同名項目があるためスキップ`
              : `${failedCount} 件は戻せませんでした`;
          const overwriteSuffix = action.hadOverwrittenItems
            ? "・上書きした項目は対象外のため Finder のゴミ箱から戻してください"
            : "";
          showToastRef.current(
            `${succeededCount} 件の移動を元に戻しました（${failureDetail}${overwriteSuffix}）`,
            "warning",
          );
          playSystemBeep();
          return;
        }

        if (totalCount === 1) {
          if (conflictCount === 1) {
            showToastRef.current(
              `「${getBaseName(action.items[0].fromPath)}」の戻し先に同名の項目があるため移動を元に戻せませんでした`,
              "warning",
            );
          } else {
            showToastRef.current(
              `移動を元に戻せませんでした: ${failedReasons[0] ?? "対象が見つかりません"}`,
              "warning",
            );
          }
        } else if (conflictCount === totalCount) {
          showToastRef.current(
            `${totalCount} 件の戻し先に同名の項目があるため移動を元に戻せませんでした`,
            "warning",
          );
        } else if (conflictCount > 0) {
          showToastRef.current(
            `移動を元に戻せませんでした（同名項目の衝突 ${conflictCount} 件を含む ${totalCount} 件）`,
            "warning",
          );
        } else {
          showToastRef.current(
            `移動を元に戻せませんでした（${totalCount} 件）`,
            "warning",
          );
        }
        playSystemBeep();
        return;
      }

      if (action.kind === "copy") {
        const initialDirs = new Set<string>([action.destDir]);
        for (const createdPath of action.createdPaths) {
          initialDirs.add(createdPath);
          initialDirs.add(getParentDir(createdPath));
        }
        selfOp = beginSelfOperationRef.current?.(Array.from(initialDirs));

        try {
          const batchResult = await invoke<BatchTrashResult>(
            "move_to_trash_batch",
            {
              paths: action.createdPaths,
              silent: true,
            },
          );

          if (batchResult.trashed_paths.length > 0) {
            syncRemovedPathsInClipboard(batchResult.trashed_paths);
            const extraTreePaths = await syncTrashedDirsAndCollectTreePaths(
              batchResult.trashed_paths,
              [
                action.destDir,
                ...batchResult.trashed_paths.map((trashedPath) =>
                  getParentDir(trashedPath),
                ),
              ],
              selfOp,
            );
            await refreshAfterFileOperation(
              activePaneId,
              undefined,
              extraTreePaths,
            );
          }

          if (
            batchResult.failed.length === 0 &&
            batchResult.trashed_paths.length > 0
          ) {
            if (action.hadOverwrittenItems) {
              showToastRef.current(
                `コピーした ${batchResult.trashed_paths.length} 件をゴミ箱へ移動して元に戻しました（上書きした項目は対象外のため、Finder のゴミ箱から戻してください）`,
                "warning",
              );
            } else if (batchResult.trashed_paths.length === 1) {
              showToastRef.current(
                "コピーした項目をゴミ箱へ移動して元に戻しました",
                "info",
              );
            } else {
              showToastRef.current(
                `コピーした ${batchResult.trashed_paths.length} 件をゴミ箱へ移動して元に戻しました`,
                "info",
              );
            }
          } else if (batchResult.trashed_paths.length > 0) {
            const overwriteSuffix = action.hadOverwrittenItems
              ? "・上書きした項目は対象外のため Finder のゴミ箱から戻してください"
              : "";
            showToastRef.current(
              `コピーした ${batchResult.trashed_paths.length} 件をゴミ箱へ移動しました（${batchResult.failed.length} 件は対象が見つからない等の理由で戻せませんでした${overwriteSuffix}）`,
              "warning",
            );
            playSystemBeep();
          } else {
            const reason =
              batchResult.failed[0]?.error ?? "対象が見つかりません";
            showToastRef.current(
              `コピーを元に戻せませんでした: ${reason}`,
              "warning",
            );
            playSystemBeep();
          }
        } catch (err) {
          showToastRef.current(
            `コピーを元に戻せませんでした: ${String(err)}`,
            "warning",
          );
          playSystemBeep();
        }
        return;
      }

      if (action.kind === "create") {
        const parentDir = getParentDir(action.createdPath);
        const itemName = getBaseName(action.createdPath);
        selfOp = beginSelfOperationRef.current?.([
          parentDir,
          action.createdPath,
        ]);

        try {
          const batchResult = await invoke<BatchTrashResult>(
            "move_to_trash_batch",
            {
              paths: [action.createdPath],
              silent: true,
            },
          );

          if (batchResult.trashed_paths.length > 0) {
            syncRemovedPathsInClipboard(batchResult.trashed_paths);
            const extraTreePaths = await syncTrashedDirsAndCollectTreePaths(
              action.isDir ? [action.createdPath] : [],
              [parentDir],
              selfOp,
            );
            await refreshAfterFileOperation(
              activePaneId,
              undefined,
              extraTreePaths,
            );
            showToastRef.current(
              `作成した「${itemName}」をゴミ箱へ移動して元に戻しました`,
              "info",
            );
          } else {
            const reason =
              batchResult.failed[0]?.error ?? "対象が見つかりません";
            showToastRef.current(
              `「${itemName}」の作成を元に戻せませんでした: ${reason}`,
              "warning",
            );
            playSystemBeep();
          }
        } catch (err) {
          showToastRef.current(
            `「${itemName}」の作成を元に戻せませんでした: ${String(err)}`,
            "warning",
          );
          playSystemBeep();
        }
      }
    } finally {
      selfOp?.end();
      isUndoingRef.current = false;
      setIsUndoing(false);
    }
  }, [
    activePaneId,
    getPane,
    onError,
    onPathRenamed,
    playSystemBeep,
    recordUndoAction,
    refreshAfterFileOperation,
    syncRemovedPathsInClipboard,
    syncTrashedDirsAndCollectTreePaths,
    updateClipboardForRenamedPath,
  ]);

  const copyPathTexts = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) {
        return;
      }
      onError(null);
      try {
        await navigator.clipboard.writeText(paths.join("\n"));
        clipboardOpSeqRef.current += 1;
        const seq = clipboardOpSeqRef.current;
        setInternalClipboard(null);
        setExternalClipboardState(null);

        const countPromise = (async () => {
          try {
            const currentCount = await invoke<number>(
              "get_clipboard_change_count",
            );
            if (clipboardOpSeqRef.current === seq) {
              lastKnownChangeCountRef.current = currentCount;
            }
          } catch {
            // changeCount の取得失敗時は次回同期に委ねる
          } finally {
            if (clipboardOpSeqRef.current === seq) {
              pendingClipboardWriteRef.current = null;
            }
          }
        })();
        pendingClipboardWriteRef.current = countPromise;
        await countPromise;
      } catch (err) {
        onError(`パスのコピーに失敗しました: ${String(err)}`);
      }
    },
    [onError, setExternalClipboardState, setInternalClipboard],
  );

  const copyPaths = useCallback(
    async (paneId: PaneId = activePaneId) => {
      const { selectedEntries } = getPane(paneId);
      if (selectedEntries.length === 0) {
        return;
      }
      await copyPathTexts(selectedEntries.map((entry) => entry.path));
    },
    [activePaneId, getPane, copyPathTexts],
  );

  const hasPasteableClipboard =
    (clipboard !== null && clipboard.items.length > 0) ||
    (externalClipboard !== null && externalClipboard.paths.length > 0);

  return {
    clipboard,
    externalClipboard,
    hasPasteableClipboard,
    conflictPrompt,
    isUndoing,
    copyItems,
    cutItems,
    copySelected,
    cutSelected,
    clearClipboard,
    syncOsClipboard,
    syncRemovedPathsInClipboard,
    transferEntries,
    pasteToDirectory,
    paste,
    resolveConflict,
    commitRename,
    createNewFolder,
    createNewTextFile,
    createFolderInDirectory,
    renameFolderFromSidebar,
    trashFolderFromSidebar,
    trashSelected,
    undoLastAction,
    copyPathTexts,
    copyPaths,
  };
}

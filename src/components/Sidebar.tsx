import { MouseEvent, useEffect, useMemo, useRef } from "react";
import { useAppIcons } from "../hooks/useAppIcons";
import { ExternalDropIndicatorInfo } from "../types/dnd";
import {
  QuickAccessEntry,
  SidebarContextMenuTarget,
  SidebarFocusedFolder,
  SidebarRenameTarget,
  SubdirectoryEntry,
  TreeRoot,
  VolumeInfo,
  VolumeKind,
} from "../types/file";
import { isAppBundle } from "../utils/fileIcon";
import { normalizePath } from "../utils/path";
import { ExternalDropIndicator } from "./ExternalDropIndicator";
import { FileEntryIcon } from "./FileEntryIcon";
import { InlineRenameInput } from "./InlineRenameInput";
import { QuickAccessIcon } from "./QuickAccessIcon";

interface SidebarProps {
  width: number;
  quickAccess: QuickAccessEntry[];
  volumes: VolumeInfo[];
  ejectingVolumePaths: Set<string>;
  roots: TreeRoot[];
  currentPath: string;
  expandedPaths: Set<string>;
  childrenMap: Record<string, SubdirectoryEntry[]>;
  loadingPaths: Set<string>;
  contextTarget: SidebarContextMenuTarget | null;
  focusedFolder: SidebarFocusedFolder | null;
  renamingTarget: SidebarRenameTarget | null;
  cutPaths: Set<string>;
  activeDropTargetKey: string | null;
  externalDropIndicator: ExternalDropIndicatorInfo | null;
  onNavigate: (path: string) => void;
  onFocusFolder: (target: SidebarFocusedFolder) => void;
  onClearFolderFocus: () => void;
  onEjectVolume: (volume: VolumeInfo) => void;
  onToggleExpand: (path: string) => void;
  onItemContextMenu: (
    event: MouseEvent<HTMLElement>,
    target: SidebarContextMenuTarget,
  ) => void;
  onRenameCommit: (targetPath: string, newName: string) => void;
  onRenameCancel: () => void;
}

/** 外部ストレージ種別ごとのインライン SVG アイコンを描画する */
function VolumeIcon({ kind }: { kind: VolumeKind }) {
  switch (kind) {
    case "external":
      return (
        <svg
          className="sidebar-volume-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="3.25" width="11" height="9.5" rx="1.5" />
          <path d="M2.5 9.5H13.5" />
          <circle cx="10.75" cy="11.15" r="0.65" fill="currentColor" stroke="none" />
        </svg>
      );
    case "diskImage":
      return (
        <svg
          className="sidebar-volume-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5.5" />
          <circle cx="8" cy="8" r="1.65" />
          <path d="M5.25 4.75A4.25 4.25 0 0 1 8 3.75" />
        </svg>
      );
    case "network":
      return (
        <svg
          className="sidebar-volume-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5.5" />
          <path d="M2.75 8H13.25" />
          <ellipse cx="8" cy="8" rx="2.5" ry="5.5" />
        </svg>
      );
  }
}

/** フォルダ階層ツリーのルートノード用インライン SVG アイコンを描画する */
function TreeRootIcon({ isRootDisk }: { isRootDisk: boolean }) {
  if (isRootDisk) {
    return (
      <svg
        className="tree-root-icon"
        viewBox="0 0 16 16"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2.25" y="3.5" width="11.5" height="9" rx="1.5" />
        <path d="M2.25 9.25H13.75" />
        <path d="M5 10.9H7.5" />
        <circle cx="11" cy="10.9" r="0.65" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  return (
    <svg
      className="tree-root-icon"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.25 7.5L8 2.5L13.75 7.5" />
      <path d="M3.75 6.25V13C3.75 13.41 4.09 13.75 4.5 13.75H11.5C11.91 13.75 12.25 13.41 12.25 13V6.25" />
      <path d="M6.5 13.75V9.75C6.5 9.34 6.84 9 7.25 9H8.75C9.16 9 9.5 9.34 9.5 9.75V13.75" />
    </svg>
  );
}

interface TreeNodeProps {
  name: string;
  path: string;
  rootPath: string;
  depth: number;
  isRoot: boolean;
  hasSubdirectories: boolean;
  currentPath: string;
  expandedPaths: Set<string>;
  childrenMap: Record<string, SubdirectoryEntry[]>;
  loadingPaths: Set<string>;
  contextTarget: SidebarContextMenuTarget | null;
  focusedFolder: SidebarFocusedFolder | null;
  renamingTarget: SidebarRenameTarget | null;
  cutPathKeys: ReadonlySet<string>;
  activeDropTargetKey: string | null;
  appIcons: ReadonlyMap<string, string>;
  onNavigate: (path: string) => void;
  onFocusFolder: (target: SidebarFocusedFolder) => void;
  onToggleExpand: (path: string) => void;
  onItemContextMenu: (
    event: MouseEvent<HTMLElement>,
    target: SidebarContextMenuTarget,
  ) => void;
  onRenameCommit: (targetPath: string, newName: string) => void;
  onRenameCancel: () => void;
}

/** フォルダツリーの1ノードと展開中の子ノードを再帰的に描画する */
function TreeNode({
  name,
  path,
  rootPath,
  depth,
  isRoot,
  hasSubdirectories,
  currentPath,
  expandedPaths,
  childrenMap,
  loadingPaths,
  contextTarget,
  focusedFolder,
  renamingTarget,
  cutPathKeys,
  activeDropTargetKey,
  appIcons,
  onNavigate,
  onFocusFolder,
  onToggleExpand,
  onItemContextMenu,
  onRenameCommit,
  onRenameCancel,
}: TreeNodeProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const isExpanded = expandedPaths.has(path);
  const isLoading = loadingPaths.has(path);
  const hasLoaded = Object.prototype.hasOwnProperty.call(childrenMap, path);
  const children = hasLoaded ? childrenMap[path] : [];
  const hasNoChildren = hasLoaded ? children.length === 0 : !hasSubdirectories;
  const isActive = currentPath === path;
  const targetKind = isRoot ? "treeRoot" : "treeFolder";
  const dropTargetKey = `${targetKind}:${path}`;
  const isDropTarget = activeDropTargetKey === dropTargetKey;
  const isRenaming =
    !isRoot &&
    renamingTarget !== null &&
    renamingTarget.rootPath === rootPath &&
    renamingTarget.path === path;
  const isContextTarget =
    contextTarget?.kind === targetKind &&
    contextTarget.rootPath === rootPath &&
    contextTarget.path === path;
  const isFocused =
    !isRoot &&
    focusedFolder !== null &&
    focusedFolder.rootPath === rootPath &&
    focusedFolder.path === path;
  const isCut =
    !isRoot && cutPathKeys.has(normalizePath(path).normalize("NFC"));
  const rowClassName = [
    "tree-row",
    isActive ? "active" : "",
    isFocused ? "focused" : "",
    isCut ? "cut" : "",
    isContextTarget ? "context-target" : "",
    isDropTarget ? "drop-target" : "",
    isRenaming ? "renaming" : "",
  ]
    .filter(Boolean)
    .join(" ");

  useEffect(() => {
    if (isRenaming) {
      rowRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [isRenaming]);

  return (
    <div className="tree-node">
      <div
        ref={rowRef}
        className={rowClassName}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
        tabIndex={isRoot ? undefined : -1}
        data-tree-folder-row={isRoot ? undefined : "true"}
        data-drop-target-path={path}
        data-drop-target-kind={targetKind}
        data-drop-target-key={dropTargetKey}
        data-drop-target-label={name}
        onClick={() => {
          if (isRenaming) {
            return;
          }
          if (!isRoot) {
            rowRef.current?.focus({ preventScroll: true });
            onFocusFolder({ rootPath, path, name });
          }
          onNavigate(path);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (isRenaming) {
            return;
          }
          onItemContextMenu(
            event,
            isRoot
              ? { kind: "treeRoot", rootPath, name, path }
              : { kind: "treeFolder", rootPath, name, path },
          );
        }}
        role="treeitem"
        aria-expanded={hasNoChildren ? undefined : isExpanded}
        aria-selected={isActive}
        title={isRenaming ? undefined : path}
      >
        {hasNoChildren && !isLoading ? (
          <span className="tree-toggle-spacer" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="tree-toggle"
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpand(path);
            }}
            aria-label={isExpanded ? `${name} を折りたたむ` : `${name} を展開`}
          >
            {isLoading ? "…" : isExpanded ? "▼" : "▶"}
          </button>
        )}
        <span className="tree-icon" aria-hidden="true">
          {isRoot ? (
            <TreeRootIcon isRootDisk={path === "/"} />
          ) : (
            <FileEntryIcon
              kind="folder"
              size={15}
              isOpen={isExpanded && !hasNoChildren}
              nativeIconUrl={appIcons.get(path) ?? null}
            />
          )}
        </span>
        {isRenaming ? (
          <InlineRenameInput
            initialName={name}
            isDir={true}
            onCommit={(newName) => onRenameCommit(path, newName)}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="tree-label">{name}</span>
        )}
      </div>

      {isExpanded && children.length > 0 && (
        <div className="tree-children" role="group">
          {children.map((child) => (
            <TreeNode
              key={child.path}
              name={child.name}
              path={child.path}
              rootPath={rootPath}
              depth={depth + 1}
              isRoot={false}
              hasSubdirectories={child.has_subdirectories}
              currentPath={currentPath}
              expandedPaths={expandedPaths}
              childrenMap={childrenMap}
              loadingPaths={loadingPaths}
              contextTarget={contextTarget}
              focusedFolder={focusedFolder}
              renamingTarget={renamingTarget}
              cutPathKeys={cutPathKeys}
              activeDropTargetKey={activeDropTargetKey}
              appIcons={appIcons}
              onNavigate={onNavigate}
              onFocusFolder={onFocusFolder}
              onToggleExpand={onToggleExpand}
              onItemContextMenu={onItemContextMenu}
              onRenameCommit={onRenameCommit}
              onRenameCancel={onRenameCancel}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** クイックアクセス・外部ストレージ・フォルダ階層ツリーを表示する左サイドバー */
export function Sidebar({
  width,
  quickAccess,
  volumes,
  ejectingVolumePaths,
  roots,
  currentPath,
  expandedPaths,
  childrenMap,
  loadingPaths,
  contextTarget,
  focusedFolder,
  renamingTarget,
  cutPaths,
  activeDropTargetKey,
  externalDropIndicator,
  onNavigate,
  onFocusFolder,
  onClearFolderFocus,
  onEjectVolume,
  onToggleExpand,
  onItemContextMenu,
  onRenameCommit,
  onRenameCancel,
}: SidebarProps) {
  const normalizedCurrentPath = normalizePath(currentPath);
  const normalizedCurrentKey = normalizedCurrentPath.normalize("NFC");
  const cutPathKeys = useMemo(
    () =>
      new Set(
        Array.from(cutPaths, (itemPath) =>
          normalizePath(itemPath).normalize("NFC"),
        ),
      ),
    [cutPaths],
  );

  const appIconTargets = useMemo(() => {
    const targets: Array<{ path: string }> = [];
    for (const expandedPath of expandedPaths) {
      const children = childrenMap[expandedPath];
      if (!children) {
        continue;
      }
      for (const child of children) {
        if (isAppBundle(child.name, true)) {
          targets.push({ path: child.path });
        }
      }
    }
    return targets;
  }, [expandedPaths, childrenMap]);
  const appIcons = useAppIcons(appIconTargets);

  return (
    <aside
      className="sidebar"
      style={{ width: `${width}px` }}
      aria-label="ナビゲーションペイン"
      onMouseDownCapture={(event) => {
        const targetElement =
          event.target instanceof Element
            ? event.target
            : event.target instanceof Node
              ? event.target.parentElement
              : null;
        if (targetElement === null) {
          onClearFolderFocus();
          return;
        }
        if (targetElement.closest(".tree-toggle, .rename-input") !== null) {
          return;
        }
        if (targetElement.closest("[data-tree-folder-row='true']") === null) {
          onClearFolderFocus();
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="sidebar-scroll">
        <section className="sidebar-section">
          <div className="sidebar-section-title">クイックアクセス</div>
          <div className="sidebar-quick-list">
            {quickAccess.map((item) => {
              const isAvailable = item.isAvailable;
              const isActive =
                isAvailable &&
                normalizedCurrentPath.length > 0 &&
                normalizePath(item.path).normalize("NFC") ===
                  normalizedCurrentKey;
              const dropTargetKey = `quickAccess:${item.id}`;
              const isDropTarget =
                isAvailable && activeDropTargetKey === dropTargetKey;
              const isContextTarget =
                contextTarget?.kind === "quickAccess" &&
                contextTarget.id === item.id;
              const itemClassName = [
                "sidebar-item",
                isActive ? "active" : "",
                isContextTarget ? "context-target" : "",
                isDropTarget ? "drop-target" : "",
                !isAvailable ? "is-unavailable" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={item.id}
                  type="button"
                  className={itemClassName}
                  aria-disabled={!isAvailable || undefined}
                  data-drop-target-path={isAvailable ? item.path : undefined}
                  data-drop-target-kind={
                    isAvailable ? "quickAccess" : undefined
                  }
                  data-drop-target-key={isAvailable ? dropTargetKey : undefined}
                  data-drop-target-label={isAvailable ? item.name : undefined}
                  onClick={() => {
                    if (!isAvailable) {
                      return;
                    }
                    onNavigate(item.path);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onItemContextMenu(event, {
                      kind: "quickAccess",
                      id: item.id,
                      name: item.name,
                      path: item.path,
                      isCustom: item.isCustom,
                      isAvailable,
                    });
                  }}
                  title={isAvailable ? item.path : `未接続: ${item.path}`}
                >
                  <span className="sidebar-item-icon" aria-hidden="true">
                    <QuickAccessIcon item={item} />
                  </span>
                  <span className="sidebar-item-label">{item.name}</span>
                </button>
              );
            })}
          </div>
        </section>

        {volumes.length > 0 && (
          <section className="sidebar-section sidebar-volumes-section">
            <div className="sidebar-section-title">外部ストレージ</div>
            <div className="sidebar-volume-list" role="list" aria-label="外部ストレージ">
              {volumes.map((volume) => {
                const volumeKey = normalizePath(volume.path).normalize("NFC");
                const isActive =
                  normalizedCurrentKey.length > 0 &&
                  volumeKey === normalizedCurrentKey;
                const isContextTarget =
                  contextTarget?.kind === "volume" &&
                  normalizePath(contextTarget.path).normalize("NFC") ===
                    volumeKey;
                const isEjecting = ejectingVolumePaths.has(volumeKey);
                const dropTargetKey = `volume:${volume.path}`;
                const isDropTarget =
                  !isEjecting && activeDropTargetKey === dropTargetKey;
                const rowClassName = [
                  "sidebar-volume-row",
                  isActive ? "active" : "",
                  isContextTarget ? "context-target" : "",
                  isDropTarget ? "drop-target" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <div
                    key={volume.path}
                    className={rowClassName}
                    role="listitem"
                    data-drop-target-path={isEjecting ? undefined : volume.path}
                    data-drop-target-kind={isEjecting ? undefined : "volume"}
                    data-drop-target-key={
                      isEjecting ? undefined : dropTargetKey
                    }
                    data-drop-target-label={
                      isEjecting ? undefined : volume.name
                    }
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onItemContextMenu(event, {
                        kind: "volume",
                        name: volume.name,
                        path: volume.path,
                        volume,
                      });
                    }}
                  >
                    <button
                      type="button"
                      className="sidebar-volume-main"
                      onClick={() => onNavigate(volume.path)}
                      title={volume.path}
                    >
                      <span className="sidebar-item-icon" aria-hidden="true">
                        <VolumeIcon kind={volume.kind} />
                      </span>
                      <span className="sidebar-item-label">{volume.name}</span>
                    </button>
                    {volume.is_ejectable && (
                      <button
                        type="button"
                        className="sidebar-eject-button"
                        disabled={isEjecting}
                        onClick={(event) => {
                          event.stopPropagation();
                          onEjectVolume(volume);
                        }}
                        aria-label={
                          isEjecting
                            ? `${volume.name} を取り出し中`
                            : `${volume.name} を取り出す`
                        }
                        title={
                          isEjecting
                            ? "取り出し中…"
                            : `${volume.name} を取り出す`
                        }
                      >
                        {isEjecting ? (
                          <span
                            className="sidebar-eject-spinner"
                            aria-hidden="true"
                          />
                        ) : (
                          "⏏"
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="sidebar-section sidebar-tree-section">
          <div className="sidebar-section-title">フォルダ</div>
          <div className="sidebar-tree" role="tree" aria-label="フォルダツリー">
            {roots.map((root) => (
              <TreeNode
                key={root.path}
                name={root.name}
                path={root.path}
                rootPath={root.path}
                depth={0}
                isRoot={true}
                hasSubdirectories={true}
                currentPath={currentPath}
                expandedPaths={expandedPaths}
                childrenMap={childrenMap}
                loadingPaths={loadingPaths}
                contextTarget={contextTarget}
                focusedFolder={focusedFolder}
                renamingTarget={renamingTarget}
                cutPathKeys={cutPathKeys}
                activeDropTargetKey={activeDropTargetKey}
                appIcons={appIcons}
                onNavigate={onNavigate}
                onFocusFolder={onFocusFolder}
                onToggleExpand={onToggleExpand}
                onItemContextMenu={onItemContextMenu}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            ))}
          </div>
        </section>
      </div>

      {externalDropIndicator !== null && (
        <ExternalDropIndicator
          indicator={externalDropIndicator}
          placement="sidebar"
        />
      )}
    </aside>
  );
}

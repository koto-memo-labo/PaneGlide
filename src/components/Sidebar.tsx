import { MouseEvent, useEffect, useRef } from "react";
import { ExternalDropIndicatorInfo } from "../types/dnd";
import {
  QuickAccessEntry,
  SidebarContextMenuTarget,
  SidebarRenameTarget,
  SubdirectoryEntry,
  TreeRoot,
  VolumeInfo,
  VolumeKind,
} from "../types/file";
import { normalizePath } from "../utils/path";
import { ExternalDropIndicator } from "./ExternalDropIndicator";
import { InlineRenameInput } from "./InlineRenameInput";
import { QuickAccessIcon } from "./QuickAccessIcon";

interface SidebarProps {
  quickAccess: QuickAccessEntry[];
  volumes: VolumeInfo[];
  ejectingVolumePaths: Set<string>;
  roots: TreeRoot[];
  currentPath: string;
  expandedPaths: Set<string>;
  childrenMap: Record<string, SubdirectoryEntry[]>;
  loadingPaths: Set<string>;
  contextTarget: SidebarContextMenuTarget | null;
  renamingTarget: SidebarRenameTarget | null;
  activeDropTargetKey: string | null;
  externalDropIndicator: ExternalDropIndicatorInfo | null;
  onNavigate: (path: string) => void;
  onEjectVolume: (volume: VolumeInfo) => void;
  onToggleExpand: (path: string) => void;
  onItemContextMenu: (
    event: MouseEvent<HTMLElement>,
    target: SidebarContextMenuTarget,
  ) => void;
  onRenameCommit: (targetPath: string, newName: string) => void;
  onRenameCancel: () => void;
}

/** 外部ストレージ種別ごとの表示アイコンを返す */
function getVolumeIcon(kind: VolumeKind): string {
  switch (kind) {
    case "external":
      return "💾";
    case "diskImage":
      return "💿";
    case "network":
      return "🌐";
  }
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
  renamingTarget: SidebarRenameTarget | null;
  activeDropTargetKey: string | null;
  onNavigate: (path: string) => void;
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
  renamingTarget,
  activeDropTargetKey,
  onNavigate,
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
  const rowClassName = [
    "tree-row",
    isActive ? "active" : "",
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
        data-drop-target-path={path}
        data-drop-target-kind={targetKind}
        data-drop-target-key={dropTargetKey}
        data-drop-target-label={name}
        onClick={() => {
          if (isRenaming) {
            return;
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
          {isExpanded && !hasNoChildren ? "📂" : "📁"}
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
              renamingTarget={renamingTarget}
              activeDropTargetKey={activeDropTargetKey}
              onNavigate={onNavigate}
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
  quickAccess,
  volumes,
  ejectingVolumePaths,
  roots,
  currentPath,
  expandedPaths,
  childrenMap,
  loadingPaths,
  contextTarget,
  renamingTarget,
  activeDropTargetKey,
  externalDropIndicator,
  onNavigate,
  onEjectVolume,
  onToggleExpand,
  onItemContextMenu,
  onRenameCommit,
  onRenameCancel,
}: SidebarProps) {
  const normalizedCurrentPath = normalizePath(currentPath);
  const normalizedCurrentKey = normalizedCurrentPath.normalize("NFC");

  return (
    <aside
      className="sidebar"
      aria-label="ナビゲーションペイン"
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
                        {getVolumeIcon(volume.kind)}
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
                renamingTarget={renamingTarget}
                activeDropTargetKey={activeDropTargetKey}
                onNavigate={onNavigate}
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

import { MouseEvent, PointerEvent, ReactNode, RefObject } from "react";
import { ExternalDropIndicatorInfo } from "../types/dnd";
import {
  ColumnHeaderContextMenuTarget,
  ColumnWidthActions,
  FileEntry,
} from "../types/file";
import { MarqueeRect, PaneController, PaneId } from "../types/pane";
import { TabItem } from "../types/tab";
import { AddressBar } from "./AddressBar";
import { ExternalDropIndicator } from "./ExternalDropIndicator";
import { FileList } from "./FileList";
import { TabBar } from "./TabBar";

interface FilePaneProps {
  paneId: PaneId;
  pane: PaneController;
  homePath: string;
  isActive: boolean;
  isDualPane: boolean;
  flexRatio: number;
  cutPaths: Set<string>;
  activeDropTargetKey: string | null;
  externalDropIndicator: ExternalDropIndicatorInfo | null;
  contextTabId: string | null;
  springLoadTabId: string | null;
  isAddressContextTarget: boolean;
  isTabListOpen: boolean;
  isColumnResizeDisabled: boolean;
  isCreateFolderDisabled: boolean;
  focusScrollSeq: number;
  marqueeRect: MarqueeRect | null;
  contextHeaderTarget: ColumnHeaderContextMenuTarget | null;
  columnActionsRef: RefObject<ColumnWidthActions | null>;
  trailingTabAction?: ReactNode;
  onActivate: (paneId: PaneId) => void;
  onToggleTabList: (paneId: PaneId) => void;
  onCloseTabList: () => void;
  onColumnResizeChange: (paneId: PaneId, isResizing: boolean) => void;
  onColumnHeaderContextMenu: (
    paneId: PaneId,
    event: MouseEvent<HTMLTableCellElement>,
    target: ColumnHeaderContextMenuTarget,
  ) => void;
  onTabContextMenu: (
    paneId: PaneId,
    event: MouseEvent<HTMLDivElement>,
    tab: TabItem,
  ) => void;
  onAddressContextMenu: (
    paneId: PaneId,
    event: MouseEvent<HTMLInputElement>,
  ) => void;
  onAddressNavigate: (paneId: PaneId, path: string) => void;
  onToolbarCreateNewFolder: (paneId: PaneId) => void;
  onRowPointerDown: (
    paneId: PaneId,
    event: PointerEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onRowClickForRename: (
    paneId: PaneId,
    event: MouseEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onListPointerDown: (
    paneId: PaneId,
    event: PointerEvent<HTMLElement>,
  ) => void;
  onRenameCommit: (paneId: PaneId, path: string, newName: string) => void;
  onRowContextMenu: (
    paneId: PaneId,
    event: MouseEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onEmptyContextMenu: (
    paneId: PaneId,
    event: MouseEvent<HTMLElement>,
  ) => void;
  onCellHoverStart: (
    cellElement: HTMLElement,
    textElement: HTMLElement | null,
    text: string,
  ) => void;
  onCellHoverEnd: (cellElement: HTMLElement) => void;
}

/** タブバー・アドレスバー・ファイル一覧で構成される1ペイン分のコンポーネント */
export function FilePane({
  paneId,
  pane,
  homePath,
  isActive,
  isDualPane,
  flexRatio,
  cutPaths,
  activeDropTargetKey,
  externalDropIndicator,
  contextTabId,
  springLoadTabId,
  isAddressContextTarget,
  isTabListOpen,
  isColumnResizeDisabled,
  isCreateFolderDisabled,
  focusScrollSeq,
  marqueeRect,
  contextHeaderTarget,
  columnActionsRef,
  trailingTabAction,
  onActivate,
  onToggleTabList,
  onCloseTabList,
  onColumnResizeChange,
  onColumnHeaderContextMenu,
  onTabContextMenu,
  onAddressContextMenu,
  onAddressNavigate,
  onToolbarCreateNewFolder,
  onRowPointerDown,
  onRowClickForRename,
  onListPointerDown,
  onRenameCommit,
  onRowContextMenu,
  onEmptyContextMenu,
  onCellHoverStart,
  onCellHoverEnd,
}: FilePaneProps) {
  const paneClassName = [
    "file-pane",
    isDualPane ? "dual" : "single",
    isActive ? "active" : "inactive",
  ].join(" ");

  return (
    <section
      className={paneClassName}
      style={isDualPane ? { flex: `${flexRatio} 1 0%` } : undefined}
      aria-label={paneId === "left" ? "左ペイン" : "右ペイン"}
      onMouseDownCapture={(event) => {
        if (event.button !== 0) {
          return;
        }
        const targetElement =
          event.target instanceof Element
            ? event.target
            : event.target instanceof Node
              ? event.target.parentElement
              : null;
        if (
          targetElement !== null &&
          targetElement.closest("[data-prevent-pane-activate='true']") !== null
        ) {
          return;
        }
        onActivate(paneId);
      }}
    >
      <TabBar
        paneId={paneId}
        tabs={pane.tabs}
        activeTabId={pane.activeTabId}
        homePath={homePath}
        contextTabId={contextTabId}
        springLoadTabId={springLoadTabId}
        isTabListOpen={isTabListOpen}
        onSelectTab={pane.selectTab}
        onAddTab={pane.handleAddTab}
        onCloseTab={pane.closeTab}
        onToggleTabList={() => onToggleTabList(paneId)}
        onCloseTabList={onCloseTabList}
        onTabContextMenu={(event, tab) => onTabContextMenu(paneId, event, tab)}
        trailingAction={trailingTabAction}
      />

      <AddressBar
        activeTabId={pane.activeTabId}
        currentPath={pane.currentPath}
        resetSeq={pane.addressResetSeq}
        canGoBack={pane.canGoBack}
        canGoForward={pane.canGoForward}
        canGoUp={pane.canGoUp}
        isContextTarget={isAddressContextTarget}
        isCreateFolderDisabled={
          isCreateFolderDisabled ||
          pane.currentPath.length === 0 ||
          pane.loading
        }
        onBack={pane.handleBack}
        onForward={pane.handleForward}
        onUp={pane.handleUp}
        onNavigate={(path) => onAddressNavigate(paneId, path)}
        onAddressContextMenu={(event) => onAddressContextMenu(paneId, event)}
        onCreateNewFolder={() => onToolbarCreateNewFolder(paneId)}
        inputRef={pane.addressInputRef}
      />

      <FileList
        paneId={paneId}
        currentPath={pane.currentPath}
        entries={pane.visibleEntries}
        selectedPaths={pane.selectedPathSet}
        focusedPath={pane.focusedPath}
        focusScrollSeq={focusScrollSeq}
        renamingPath={pane.renamingPath}
        cutPaths={cutPaths}
        activeDropTargetKey={activeDropTargetKey}
        sort={pane.sort}
        loading={pane.loading}
        isColumnResizeDisabled={isColumnResizeDisabled}
        marqueeRect={marqueeRect}
        contextHeaderTarget={contextHeaderTarget}
        columnActionsRef={columnActionsRef}
        onColumnResizeChange={(resizing) =>
          onColumnResizeChange(paneId, resizing)
        }
        onColumnHeaderContextMenu={(event, target) =>
          onColumnHeaderContextMenu(paneId, event, target)
        }
        onRowClick={pane.handleRowClick}
        onRowClickForRename={(event, entry) => {
          onRowClickForRename(paneId, event, entry);
        }}
        onRowPointerDown={(event, entry) => {
          onRowPointerDown(paneId, event, entry);
        }}
        onListPointerDown={(event) => {
          onListPointerDown(paneId, event);
        }}
        onClearSelection={pane.clearSelection}
        onOpen={(entry) => {
          void pane.handleOpenEntry(entry);
        }}
        onOpenInNewTab={pane.handleOpenInNewTab}
        onSortChange={pane.handleSortChange}
        onRenameCommit={(targetPath, newName) => {
          onRenameCommit(paneId, targetPath, newName);
        }}
        onRenameCancel={pane.cancelRename}
        onRowContextMenu={(event, entry) => {
          onRowContextMenu(paneId, event, entry);
        }}
        onEmptyContextMenu={(event) => {
          onEmptyContextMenu(paneId, event);
        }}
        onCellHoverStart={onCellHoverStart}
        onCellHoverEnd={onCellHoverEnd}
      />

      {externalDropIndicator !== null && (
        <ExternalDropIndicator
          indicator={externalDropIndicator}
          placement="pane"
        />
      )}
    </section>
  );
}

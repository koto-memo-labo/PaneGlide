import {
  MouseEvent,
  PointerEvent,
  RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useAppIcons } from "../hooks/useAppIcons";
import { useColumnWidths } from "../hooks/useColumnWidths";
import {
  ColumnHeaderContextMenuTarget,
  ColumnKey,
  ColumnWidthActions,
  FileEntry,
  SortConfig,
  SortField,
} from "../types/file";
import { MarqueeRect, PaneId } from "../types/pane";
import {
  COLUMN_LABELS,
  measureAutoFitAllColumnWidths,
  measureAutoFitColumnWidth,
} from "../utils/columnAutoFit";
import { isAppBundle, resolveFileIconKind } from "../utils/fileIcon";
import { formatFileSize, formatModified, getFileKind } from "../utils/format";
import { FileEntryIcon } from "./FileEntryIcon";
import { InlineRenameInput } from "./InlineRenameInput";

interface FileListProps {
  paneId: PaneId;
  currentPath: string;
  entries: FileEntry[];
  selectedPaths: Set<string>;
  focusedPath: string | null;
  focusScrollSeq?: number;
  renamingPath: string | null;
  cutPaths: Set<string>;
  activeDropTargetKey: string | null;
  sort: SortConfig;
  loading: boolean;
  isColumnResizeDisabled: boolean;
  marqueeRect: MarqueeRect | null;
  contextHeaderTarget: ColumnHeaderContextMenuTarget | null;
  columnActionsRef?: RefObject<ColumnWidthActions | null>;
  onColumnResizeChange: (isResizing: boolean) => void;
  onColumnHeaderContextMenu: (
    event: MouseEvent<HTMLTableCellElement>,
    target: ColumnHeaderContextMenuTarget,
  ) => void;
  onRowClick: (
    path: string,
    modifiers: { metaKey: boolean; shiftKey: boolean },
  ) => void;
  onRowClickForRename: (
    event: MouseEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onRowPointerDown: (
    event: PointerEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onListPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onClearSelection: () => void;
  onOpen: (entry: FileEntry) => void;
  onOpenInNewTab: (path: string) => void;
  onSortChange: (field: SortField) => void;
  onRenameCommit: (path: string, newName: string) => void;
  onRenameCancel: () => void;
  onRowContextMenu: (
    event: MouseEvent<HTMLTableRowElement>,
    entry: FileEntry,
  ) => void;
  onEmptyContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onCellHoverStart: (
    cellElement: HTMLElement,
    textElement: HTMLElement | null,
    text: string,
  ) => void;
  onCellHoverEnd: (cellElement: HTMLElement) => void;
}

const COLUMNS: { field: ColumnKey; label: string; className: string }[] = [
  { field: "name", label: COLUMN_LABELS.name, className: "col-name" },
  { field: "modified", label: COLUMN_LABELS.modified, className: "col-modified" },
  { field: "kind", label: COLUMN_LABELS.kind, className: "col-kind" },
  { field: "size", label: COLUMN_LABELS.size, className: "col-size" },
];

/** コンテナ内から指定パスに一致するデータ行要素を検索する */
function findRowByPath(
  container: HTMLElement,
  targetPath: string,
): HTMLTableRowElement | null {
  const rows = container.querySelectorAll<HTMLTableRowElement>(
    "tbody tr.file-row[data-entry-path]",
  );
  for (const row of rows) {
    if (row.dataset.entryPath === targetPath) {
      return row;
    }
  }
  return null;
}

/** 固定ヘッダー（thead）の高さを差し引いた可視領域へ対象行が収まるようスクロール位置を補正する */
function scrollRowIntoView(
  container: HTMLElement,
  row: HTMLElement,
  options?: { ensureNameColumnVisible?: boolean },
): void {
  const containerRect = container.getBoundingClientRect();
  const thead = container.querySelector("thead");
  const headerHeight =
    thead !== null ? Math.ceil(thead.getBoundingClientRect().height) : 0;

  const visibleTop = containerRect.top + container.clientTop + headerHeight;
  const visibleBottom =
    containerRect.top + container.clientTop + container.clientHeight;
  const rowRect = row.getBoundingClientRect();

  if (visibleBottom > visibleTop) {
    if (rowRect.top < visibleTop) {
      container.scrollTop = Math.max(
        0,
        container.scrollTop + (rowRect.top - visibleTop),
      );
    } else if (rowRect.bottom > visibleBottom) {
      const maxScrollTop = Math.max(
        0,
        container.scrollHeight - container.clientHeight,
      );
      container.scrollTop = Math.min(
        maxScrollTop,
        container.scrollTop + (rowRect.bottom - visibleBottom),
      );
    }
  }

  if (options?.ensureNameColumnVisible && container.scrollLeft > 0) {
    const nameCell = row.querySelector<HTMLElement>("td.col-name");
    if (nameCell !== null) {
      const visibleLeft = containerRect.left + container.clientLeft;
      const nameRect = nameCell.getBoundingClientRect();
      if (nameRect.left < visibleLeft) {
        container.scrollLeft = Math.max(
          0,
          container.scrollLeft + (nameRect.left - visibleLeft),
        );
      }
    }
  }
}

/** フォルダ内のファイル・フォルダ一覧を詳細テーブル形式で描画するコンポーネント */
export function FileList({
  paneId,
  currentPath,
  entries,
  selectedPaths,
  focusedPath,
  focusScrollSeq = 0,
  renamingPath,
  cutPaths,
  activeDropTargetKey,
  sort,
  loading,
  isColumnResizeDisabled,
  marqueeRect,
  contextHeaderTarget,
  columnActionsRef,
  onColumnResizeChange,
  onColumnHeaderContextMenu,
  onRowClick,
  onRowClickForRename,
  onRowPointerDown,
  onListPointerDown,
  onClearSelection,
  onOpen,
  onOpenInNewTab,
  onSortChange,
  onRenameCommit,
  onRenameCancel,
  onRowContextMenu,
  onEmptyContextMenu,
  onCellHoverStart,
  onCellHoverEnd,
}: FileListProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const entriesRef = useRef<FileEntry[]>(entries);
  entriesRef.current = entries;
  const marqueeRectRef = useRef<MarqueeRect | null>(marqueeRect);
  marqueeRectRef.current = marqueeRect;
  const lastScrolledRenamePathRef = useRef<string | null>(null);

  const appIconTargets = useMemo(
    () =>
      entries
        .filter((entry) => isAppBundle(entry.name, entry.is_dir))
        .map((entry) => ({ path: entry.path, modified: entry.modified })),
    [entries],
  );
  const appIcons = useAppIcons(appIconTargets);

  const {
    widths,
    totalWidth,
    resizingColumn,
    isResizing,
    handleResizePointerDown,
    setColumnWidth,
    setAllColumnWidths,
    resetColumnWidth,
    resetAllColumnWidths,
  } = useColumnWidths({
    paneId,
    disabled: isColumnResizeDisabled,
    onResizeStateChange: onColumnResizeChange,
  });

  const autoFitColumn = useCallback(
    (column: ColumnKey) => {
      const nextWidth = measureAutoFitColumnWidth(
        tableRef.current,
        column,
        entriesRef.current,
      );
      setColumnWidth(column, nextWidth);
    },
    [setColumnWidth],
  );

  const autoFitAllColumns = useCallback(() => {
    const nextWidths = measureAutoFitAllColumnWidths(
      tableRef.current,
      entriesRef.current,
    );
    setAllColumnWidths(nextWidths);
  }, [setAllColumnWidths]);

  useLayoutEffect(() => {
    if (!columnActionsRef) {
      return;
    }
    columnActionsRef.current = {
      autoFitColumn,
      autoFitAllColumns,
      resetColumnWidth,
      resetAllColumnWidths,
    };
    return () => {
      columnActionsRef.current = null;
    };
  }, [
    columnActionsRef,
    autoFitColumn,
    autoFitAllColumns,
    resetColumnWidth,
    resetAllColumnWidths,
  ]);
  const paneDropTargetKey =
    currentPath.length > 0 ? `paneArea:${paneId}:${currentPath}` : null;
  const isPaneDropTarget =
    paneDropTargetKey !== null && activeDropTargetKey === paneDropTargetKey;
  const hasRowDropTarget =
    activeDropTargetKey !== null &&
    activeDropTargetKey.startsWith(`folderRow:${paneId}:`);

  useLayoutEffect(() => {
    if (renamingPath === null) {
      lastScrolledRenamePathRef.current = null;
      return;
    }
    if (lastScrolledRenamePathRef.current === renamingPath) {
      return;
    }
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const row = findRowByPath(container, renamingPath);
    if (row === null) {
      return;
    }
    scrollRowIntoView(container, row, { ensureNameColumnVisible: true });
    lastScrolledRenamePathRef.current = renamingPath;
  }, [renamingPath, entries]);

  useLayoutEffect(() => {
    if (focusedPath === null || marqueeRectRef.current !== null) {
      return;
    }
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const row = findRowByPath(container, focusedPath);
    if (row !== null) {
      scrollRowIntoView(container, row);
    }
  }, [focusedPath, focusScrollSeq]);

  const renderSortIndicator = (field: SortField) => {
    if (sort.field !== field) {
      return null;
    }
    return (
      <span className="sort-indicator">
        {sort.direction === "asc" ? " ▲" : " ▼"}
      </span>
    );
  };

  const containerClassName = [
    "file-list-container",
    isPaneDropTarget ? "drop-target" : "",
    hasRowDropTarget ? "has-row-drop-target" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <main
      ref={containerRef}
      className={containerClassName}
      data-drop-target-path={currentPath.length > 0 ? currentPath : undefined}
      data-drop-target-kind={currentPath.length > 0 ? "paneArea" : undefined}
      data-drop-target-pane-id={currentPath.length > 0 ? paneId : undefined}
      data-drop-target-key={paneDropTargetKey ?? undefined}
      onPointerDown={onListPointerDown}
      onClick={() => onClearSelection()}
      onContextMenu={(event) => {
        event.preventDefault();
        onEmptyContextMenu(event);
      }}
    >
      <table
        ref={tableRef}
        className="file-table"
        style={{ width: `${totalWidth}px` }}
      >
        <colgroup>
          {COLUMNS.map((column) => (
            <col
              key={column.field}
              style={{ width: `${widths[column.field]}px` }}
            />
          ))}
          <col className="col-filler" />
        </colgroup>
        <thead
          data-drop-ignore="true"
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <tr>
            {COLUMNS.map((column) => {
              const isContextTarget =
                contextHeaderTarget?.kind === "column" &&
                contextHeaderTarget.column === column.field;

              return (
                <th
                  key={column.field}
                  className={[
                    column.className,
                    resizingColumn === column.field ? "resizing" : "",
                    isContextTarget ? "context-target" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => {
                    if (isResizing) {
                      return;
                    }
                    onSortChange(column.field);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onColumnHeaderContextMenu(event, {
                      kind: "column",
                      column: column.field,
                    });
                  }}
                >
                  <div className="column-header-content">
                    <span className="column-header-label">{column.label}</span>
                    {renderSortIndicator(column.field)}
                  </div>
                  <div
                    className={`column-resize-handle${
                      resizingColumn === column.field ? " resizing" : ""
                    }`}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`${column.label}列の幅を調整`}
                    title="ドラッグで幅を調整 / ダブルクリックで内容に合わせる / Option+ダブルクリックで初期幅にリセット"
                    onPointerDown={(event) =>
                      handleResizePointerDown(column.field, event)
                    }
                    onClick={(event) => {
                      // ダブルクリックやハンドルクリック時に親 <th> のソート切替が誤発火しないよう抑止
                      event.stopPropagation();
                    }}
                    onDoubleClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (isColumnResizeDisabled) {
                        return;
                      }
                      if (event.altKey) {
                        resetColumnWidth(column.field);
                        return;
                      }
                      autoFitColumn(column.field);
                    }}
                  />
                </th>
              );
            })}
            <th
              className={`col-filler${
                contextHeaderTarget?.kind === "filler" ? " context-target" : ""
              }`}
              aria-hidden="true"
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onColumnHeaderContextMenu(event, { kind: "filler" });
              }}
            />
          </tr>
        </thead>
        <tbody>
          {!loading && entries.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={5}>このフォルダは空です</td>
            </tr>
          ) : (
            entries.map((entry) => {
              const isSelected = selectedPaths.has(entry.path);
              const isRenaming = entry.path === renamingPath;
              const isCut = cutPaths.has(entry.path);
              const iconKind = resolveFileIconKind(entry.name, entry.is_dir);
              const nativeIconUrl = appIcons.get(entry.path) ?? null;
              const modifiedText = formatModified(entry.modified);
              const kindText = getFileKind(entry);
              const sizeText = formatFileSize(entry.size, entry.is_dir);
              const canDropIntoRow = entry.is_dir && !isRenaming;
              const rowDropTargetKey = canDropIntoRow
                ? `folderRow:${paneId}:${entry.path}`
                : null;
              const isRowDropTarget =
                rowDropTargetKey !== null &&
                activeDropTargetKey === rowDropTargetKey;
              const rowClassName = [
                "file-row",
                entry.is_hidden ? "hidden-entry" : "",
                isRenaming ? "renaming" : "",
                isSelected ? "selected" : "",
                isCut ? "cut" : "",
                isRowDropTarget ? "drop-target" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <tr
                  key={entry.path}
                  className={rowClassName}
                  data-entry-path={entry.path}
                  data-drop-target-path={canDropIntoRow ? entry.path : undefined}
                  data-drop-target-kind={canDropIntoRow ? "folderRow" : undefined}
                  data-drop-target-pane-id={canDropIntoRow ? paneId : undefined}
                  data-drop-target-key={rowDropTargetKey ?? undefined}
                  data-drop-target-label={canDropIntoRow ? entry.name : undefined}
                  onPointerDown={(event) => onRowPointerDown(event, entry)}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRowClickForRename(event, entry);
                    onRowClick(entry.path, {
                      metaKey: event.metaKey,
                      shiftKey: event.shiftKey,
                    });
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 1 && entry.is_dir && !isRenaming) {
                      event.preventDefault();
                    }
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1 && entry.is_dir && !isRenaming) {
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenInNewTab(entry.path);
                    }
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    if (isRenaming) {
                      return;
                    }
                    if (event.altKey) {
                      if (entry.is_dir) {
                        onOpenInNewTab(entry.path);
                      }
                      return;
                    }
                    onOpen(entry);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onRowContextMenu(event, entry);
                  }}
                >
                  <td
                    className="col-name"
                    onMouseEnter={(event) => {
                      if (isRenaming) {
                        return;
                      }
                      const textEl =
                        event.currentTarget.querySelector<HTMLElement>(
                          ".entry-name",
                        );
                      onCellHoverStart(event.currentTarget, textEl, entry.name);
                    }}
                    onMouseLeave={(event) => {
                      onCellHoverEnd(event.currentTarget);
                    }}
                  >
                    <div className="name-cell-inner">
                      {isRenaming ? (
                        <>
                          <span className="entry-icon" aria-hidden="true">
                            <FileEntryIcon
                              kind={iconKind}
                              size={16}
                              nativeIconUrl={nativeIconUrl}
                            />
                          </span>
                          <InlineRenameInput
                            initialName={entry.name}
                            isDir={entry.is_dir}
                            onCommit={(newName) =>
                              onRenameCommit(entry.path, newName)
                            }
                            onCancel={onRenameCancel}
                          />
                        </>
                      ) : (
                        <span className="entry-name-hit" data-drag-handle="true">
                          <span className="entry-icon" aria-hidden="true">
                            <FileEntryIcon
                              kind={iconKind}
                              size={16}
                              nativeIconUrl={nativeIconUrl}
                            />
                          </span>
                          <span className="entry-name" data-rename-trigger="true">
                            {entry.name}
                          </span>
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className="col-modified"
                    onMouseEnter={(event) => {
                      const textEl =
                        event.currentTarget.querySelector<HTMLElement>(
                          ".cell-text",
                        );
                      onCellHoverStart(
                        event.currentTarget,
                        textEl,
                        modifiedText,
                      );
                    }}
                    onMouseLeave={(event) => {
                      onCellHoverEnd(event.currentTarget);
                    }}
                  >
                    <span className="cell-text">{modifiedText}</span>
                  </td>
                  <td
                    className="col-kind"
                    onMouseEnter={(event) => {
                      const textEl =
                        event.currentTarget.querySelector<HTMLElement>(
                          ".cell-text",
                        );
                      onCellHoverStart(event.currentTarget, textEl, kindText);
                    }}
                    onMouseLeave={(event) => {
                      onCellHoverEnd(event.currentTarget);
                    }}
                  >
                    <span className="cell-text">{kindText}</span>
                  </td>
                  <td
                    className="col-size"
                    onMouseEnter={(event) => {
                      const textEl =
                        event.currentTarget.querySelector<HTMLElement>(
                          ".cell-text",
                        );
                      onCellHoverStart(event.currentTarget, textEl, sizeText);
                    }}
                    onMouseLeave={(event) => {
                      onCellHoverEnd(event.currentTarget);
                    }}
                  >
                    <span className="cell-text">{sizeText}</span>
                  </td>
                  <td
                    className="col-filler"
                    aria-hidden="true"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onEmptyContextMenu(event);
                    }}
                  />
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      {marqueeRect !== null && (
        <div
          className="marquee-selection-box"
          aria-hidden="true"
          style={{
            left: `${marqueeRect.left}px`,
            top: `${marqueeRect.top}px`,
            width: `${marqueeRect.width}px`,
            height: `${marqueeRect.height}px`,
          }}
        />
      )}
    </main>
  );
}

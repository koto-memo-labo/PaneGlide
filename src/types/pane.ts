import { RefObject } from "react";
import {
  ColumnHeaderContextMenuTarget,
  ContextMenuTarget,
  FileEntry,
  SidebarContextMenuTarget,
  SortConfig,
  SortField,
  TransferMode,
} from "./file";
import {
  NavigateOption,
  NavigateResult,
  TabContextMenuTarget,
  TabItem,
} from "./tab";

/** ペインの識別子 */
export type PaneId = "left" | "right";

/** ナビゲーション・タブ切替直前通知の種別コンテキスト */
export type BeforeNavigateContext =
  | { kind: "navigate" }
  | { kind: "tabSwitch"; tabId: string };

/** 矩形選択開始前の選択状態スナップショット */
export interface SelectionSnapshot {
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
}

/** 1ペイン分の状態引き継ぎ用スナップショット */
export interface PaneSnapshot {
  tabs: TabItem[];
  activeTabId: string;
  parentPath: string | null;
  entries: FileEntry[];
  sort: SortConfig;
  selection: SelectionSnapshot;
  loading: boolean;
}

/** 矩形範囲選択の描画座標（コンテナ内コンテンツ座標系） */
export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** タイプアヘッド検索の入力パラメータ */
export interface TypeAheadSearchParams {
  entries: readonly FileEntry[];
  focusedPath: string | null;
  previousBuffer: string;
  key: string;
}

/** タイプアヘッド検索の解決結果 */
export interface TypeAheadSearchResult {
  nextBuffer: string;
  matchedPath: string | null;
}

/** エラー・通知ポップアップダイアログの表示状態 */
export interface AlertDialogState {
  title: string;
  message: string;
}

/** 右クリックメニューの表示状態（ペイン内・左サイドバー・タブバー・アドレスバー・列ヘッダー共通） */
export type AppContextMenuState =
  | {
      scope: "pane";
      paneId: PaneId;
      x: number;
      y: number;
      target: ContextMenuTarget;
    }
  | {
      scope: "sidebar";
      x: number;
      y: number;
      target: SidebarContextMenuTarget;
    }
  | {
      scope: "tab";
      paneId: PaneId;
      x: number;
      y: number;
      target: TabContextMenuTarget;
    }
  | {
      scope: "address";
      paneId: PaneId;
      x: number;
      y: number;
    }
  | {
      scope: "columnHeader";
      paneId: PaneId;
      x: number;
      y: number;
      target: ColumnHeaderContextMenuTarget;
    };

/** ファイル・フォルダの共通転送処理に渡すオプション */
export interface TransferEntriesOptions {
  sourcePaths: string[];
  destDir: string;
  mode: TransferMode;
  targetPaneId?: PaneId;
  sourceIsDirMap?: Record<string, boolean>;
}

/** ファイル操作後の再読み込み対象を制御するオプション */
export interface RefreshAfterOperationOptions {
  /** 指定された場合、現在パスがこのディレクトリと一致するペインおよびツリーのみ更新する */
  onlyMatchingDir?: string;
  /** true の場合、ペイン一覧の更新完了時点で先に解決し、サイドバーツリー更新はバックグラウンド継続する */
  prioritizePaneRefresh?: boolean;
}

/** 1ペイン分の状態と操作をまとめたコントローラー型 */
export interface PaneController {
  tabs: TabItem[];
  activeTabId: string;
  activeTab: TabItem | null;
  currentPath: string;
  parentPath: string | null;
  visibleEntries: FileEntry[];
  selectedPathSet: Set<string>;
  selectedEntries: FileEntry[];
  singleSelectedEntry: FileEntry | null;
  activeSelectedEntry: FileEntry | null;
  focusedPath: string | null;
  renamingPath: string | null;
  sort: SortConfig;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  canGoUp: boolean;
  addressInputRef: RefObject<HTMLInputElement | null>;
  addressResetSeq: number;
  initialize: (initialPath: string) => void;
  reset: () => void;
  getPaneSnapshot: () => PaneSnapshot;
  adoptPaneSnapshot: (snapshot: PaneSnapshot) => void;
  navigateTo: (path: string, option?: NavigateOption) => Promise<NavigateResult>;
  resetAddressInput: () => void;
  refreshDirectory: (nextSelectedPaths?: string[]) => Promise<void>;
  syncRenamedPath: (oldPath: string, newPath: string) => void;
  evacuateTrashedPath: (trashedPath: string, fallbackPath: string) => boolean;
  handleBack: () => void;
  handleForward: () => void;
  handleUp: () => void;
  selectTab: (tabId: string) => void;
  selectAdjacentTab: (direction: "next" | "prev") => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeTabsToRight: (tabId: string) => void;
  handleAddTab: () => void;
  handleOpenInNewTab: (path: string) => void;
  handleOpenEntry: (entry: FileEntry) => Promise<void>;
  handleSortChange: (field: SortField) => void;
  clearSelection: () => void;
  selectSingle: (path: string) => void;
  selectMultiple: (paths: string[]) => void;
  selectAll: () => void;
  getSelectionSnapshot: () => SelectionSnapshot;
  applyMarqueeSelection: (
    paths: string[],
    focusPath: string | null,
    anchorPath: string | null,
  ) => void;
  restoreSelectionSnapshot: (snapshot: SelectionSnapshot) => void;
  handleRowClick: (
    path: string,
    modifiers: { metaKey: boolean; shiftKey: boolean },
  ) => void;
  handleRowContextMenuSelect: (path: string) => void;
  moveSelection: (direction: "up" | "down", extend: boolean) => void;
  startRename: () => void;
  startRenamePath: (path: string) => void;
  cancelRename: () => void;
  focusAddressBar: () => void;
}

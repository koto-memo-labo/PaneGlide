/** ファイルおよびフォルダの1エントリを表す型（Rust側 FileEntry と一致） */
export interface FileEntry {
  name: string;
  path: string;
  size: number;
  modified: number | null;
  is_dir: boolean;
  is_hidden: boolean;
}

/** ディレクトリ一覧取得の結果を表す型（Rust側 DirectoryListing と一致） */
export interface DirectoryListing {
  current_path: string;
  parent_path: string | null;
  entries: FileEntry[];
}

/** ソート対象の列 */
export type SortField = "name" | "modified" | "kind" | "size";

/** 詳細表示テーブルの列キー */
export type ColumnKey = SortField;

/** 列ごとのピクセル幅マップ */
export type ColumnWidths = Record<ColumnKey, number>;

/** 列幅の初期値および制約 */
export interface ColumnWidthConstraint {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
}

/** 列ヘッダー右クリックメニューの対象 */
export type ColumnHeaderContextMenuTarget =
  | { kind: "column"; column: ColumnKey }
  | { kind: "filler" };

/** ペイン単位のテーブル列幅操作ハンドラ */
export interface ColumnWidthActions {
  autoFitColumn: (column: ColumnKey) => void;
  autoFitAllColumns: () => void;
  resetColumnWidth: (column: ColumnKey) => void;
  resetAllColumnWidths: () => void;
}

/** ソート方向 */
export type SortDirection = "asc" | "desc";

/** ソート設定 */
export interface SortConfig {
  field: SortField;
  direction: SortDirection;
}

/** コピー・移動コマンドの処理結果を表す型（Rust側 TransferOutcome と一致） */
export type TransferOutcome =
  | {
      status: "completed";
      dest_path: string;
    }
  | {
      status: "skipped_same_dir";
      dest_path: string;
    }
  | {
      status: "conflict";
      name: string;
      dest_path: string;
      source_is_dir: boolean;
      dest_is_dir: boolean;
    };

/** 同名衝突ダイアログで選択される操作 */
export type ConflictAction = "overwrite" | "skip" | "cancel";

/** 同名衝突ダイアログの回答結果 */
export interface ConflictResolution {
  action: ConflictAction;
  applyToAll: boolean;
}

/** ファイル・フォルダ転送処理のモード */
export type TransferMode = "copy" | "move";

/** 共通転送処理の実行結果 */
export interface TransferEntriesResult {
  succeededDestPaths: string[];
  affectedDirs: string[];
  errors: string[];
  cancelled: boolean;
}

/** 同名衝突ダイアログの表示状態 */
export interface ConflictPromptState {
  mode: TransferMode;
  name: string;
  destPath: string;
  sourceIsDir: boolean;
  destIsDir: boolean;
  remainingCount: number;
}

/** クリップボード操作モード */
export type ClipboardMode = "copy" | "cut";

/** アプリ内クリップボードに保持する単一項目 */
export interface ClipboardItem {
  path: string;
  name: string;
  isDir: boolean;
}

/** アプリ内クリップボードの状態 */
export interface ClipboardState {
  mode: ClipboardMode;
  items: ClipboardItem[];
}

/** OS クリップボードから取得したファイル一覧と変更カウント（Rust側 OsClipboardFiles と一致） */
export interface OsClipboardFiles {
  change_count: number;
  paths: string[];
}

/** OS クリップボード経由の外部コピー状態 */
export interface ExternalClipboardState {
  paths: string[];
  changeCount: number;
}

/** クイックアクセス項目の識別子 */
export type QuickAccessId =
  | "home"
  | "desktop"
  | "downloads"
  | "documents"
  | "applications";

/** クイックアクセス項目を表す型（Rust側 QuickAccessItem と一致） */
export interface QuickAccessItem {
  id: QuickAccessId;
  name: string;
  path: string;
}

/** localStorage に永続化するユーザー追加クイックアクセス項目 */
export interface StoredCustomQuickAccessItem {
  path: string;
  volumeUuid: string | null;
  volumeRoot: string | null;
  relativePath: string | null;
}

/** サイドバー表示用のクイックアクセス項目（デフォルト項目とユーザー追加項目を区別する） */
export type QuickAccessEntry =
  | {
      id: QuickAccessId;
      name: string;
      path: string;
      isCustom: false;
      isAvailable: true;
    }
  | {
      id: string;
      name: string;
      path: string;
      isCustom: true;
      isAvailable: boolean;
    };

/** フォルダツリー用のサブディレクトリ項目を表す型（Rust側 SubdirectoryEntry と一致） */
export interface SubdirectoryEntry {
  name: string;
  path: string;
  has_subdirectories: boolean;
}

/** 外部ストレージの種別（Rust側 VolumeKind と一致） */
export type VolumeKind = "external" | "diskImage" | "network";

/** 外部ストレージ1件分の情報（Rust側 VolumeInfo と一致） */
export interface VolumeInfo {
  name: string;
  path: string;
  kind: VolumeKind;
  is_ejectable: boolean;
  volume_uuid: string | null;
}

/** フォルダツリーのルートノード */
export interface TreeRoot {
  name: string;
  path: string;
}

/** 左サイドバー右クリックメニューの対象種別 */
export type SidebarContextMenuTargetKind =
  | "quickAccess"
  | "volume"
  | "treeRoot"
  | "treeFolder";

/** 左サイドバー右クリックメニューの対象 */
export type SidebarContextMenuTarget =
  | {
      kind: "quickAccess";
      id: string;
      name: string;
      path: string;
      isCustom: boolean;
      isAvailable: boolean;
    }
  | {
      kind: "volume";
      name: string;
      path: string;
      volume: VolumeInfo;
    }
  | {
      kind: "treeRoot";
      rootPath: string;
      name: string;
      path: string;
    }
  | {
      kind: "treeFolder";
      rootPath: string;
      name: string;
      path: string;
    };

/** 左サイドバーでインラインリネーム中の対象 */
export interface SidebarRenameTarget {
  rootPath: string;
  path: string;
}

/** 左サイドバーのフォルダ階層ツリーでフォーカス中のサブフォルダ対象 */
export interface SidebarFocusedFolder {
  rootPath: string;
  path: string;
  name: string;
}

/** 右クリックメニューの対象 */
export type ContextMenuTarget =
  | { kind: "entry"; entry: FileEntry }
  | { kind: "empty" };

/** 右クリックメニューの1項目 */
export type ContextMenuItem =
  | { type: "separator"; id: string }
  | {
      type: "action";
      id: string;
      label: string;
      shortcut?: string;
      disabled?: boolean;
      danger?: boolean;
      onSelect: () => void;
    };

/** セルツールチップの基準矩形 */
export interface CellTooltipAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** 見切れセル用カスタムツールチップの表示状態 */
export interface CellTooltipState {
  text: string;
  anchorRect: CellTooltipAnchorRect;
}

/** ファイル監視イベントのペイロード（Rust側 FsChangedPayload と一致） */
export interface FsChangedPayload {
  changed_dirs: string[];
  removed_dirs: string[];
}

/** 一括ゴミ箱移動で失敗した 1 件の詳細（Rust側 BatchTrashFailure と一致） */
export interface BatchTrashFailure {
  path: string;
  error: string;
}

/** 一括ゴミ箱移動の処理結果（Rust側 BatchTrashResult と一致） */
export interface BatchTrashResult {
  trashed_paths: string[];
  failed: BatchTrashFailure[];
}

/** 自アプリ操作中の二重リフレッシュ抑止ガード */
export interface SelfOperationGuard {
  addDirs: (dirs: string[]) => void;
  end: () => void;
}

/** 自アプリ操作の抑止ウィンドウを開始する関数型 */
export type BeginSelfOperation = (dirs: string[]) => SelfOperationGuard;

/** 直前 1 操作のアンドゥ対象を表す判別共用体型 */
export type UndoAction =
  | {
      kind: "rename";
      fromPath: string;
      toPath: string;
      isDir: boolean;
    }
  | {
      kind: "move";
      items: Array<{ fromPath: string; toPath: string; isDir: boolean }>;
      hadOverwrittenItems: boolean;
    }
  | {
      kind: "copy";
      createdPaths: string[];
      destDir: string;
      hadOverwrittenItems: boolean;
    }
  | {
      kind: "create";
      createdPath: string;
      isDir: boolean;
    }
  | {
      kind: "unsupported";
      reason: "trash" | "overwrite";
    };

/** トースト通知の種別 */
export type ToastVariant = "info" | "warning";

/** トースト通知の表示メッセージ */
export interface ToastMessage {
  id: number;
  message: string;
  variant: ToastVariant;
}

/** ファイル・フォルダのアイコン表示カテゴリ */
export type FileIconKind =
  | "folder"
  | "image"
  | "pdf"
  | "text"
  | "code"
  | "spreadsheet"
  | "document"
  | "presentation"
  | "archive"
  | "video"
  | "audio"
  | "generic";

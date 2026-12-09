import { TransferMode } from "./file";
import { PaneId } from "./pane";

/** アプリ内 D&D のドロップ先要素種別 */
export type DropTargetKind =
  | "folderRow"
  | "paneArea"
  | "quickAccess"
  | "volume"
  | "treeRoot"
  | "treeFolder";

/** ドラッグ中の単一対象項目 */
export interface DragItem {
  path: string;
  name: string;
  isDir: boolean;
}

/** 検出されたドロップ先情報 */
export interface DropTarget {
  key: string;
  kind: DropTargetKind;
  path: string;
  paneId?: PaneId;
  label?: string;
}

/** アクティブなドラッグ状態 */
export interface ActiveDragState {
  sourcePaneId: PaneId;
  items: DragItem[];
  mode: TransferMode;
  clientX: number;
  clientY: number;
  dropTarget: DropTarget | null;
}

/** 外部アプリからのファイルドラッグ状態 */
export interface ExternalDropState {
  paths: string[];
  dropTarget: DropTarget | null;
}

/** 外部ドロップ時のインジケーター表示情報（ホバー中／コピー進行中） */
export type ExternalDropIndicatorInfo =
  | {
      status: "hover";
      label: string;
      count: number;
    }
  | {
      status: "copying";
      count: number;
    };

/** 外部ドロップによるコピー進行中の表示位置と件数 */
export interface ExternalCopyProgress {
  placement: "left" | "right" | "sidebar";
  count: number;
}

/** macOS ネイティブドラッグアウト終了イベントのペイロード（Rust 側 ExternalDragEndedPayload と一致） */
export interface ExternalDragEndedPayload {
  operation: string;
}

/** ドラッグ中のホバー切替対象タブ情報 */
export interface SpringLoadedTabTarget {
  paneId: PaneId;
  tabId: string;
}

/** スプリングロードタブ待機を発火させたドラッグ種別 */
export type SpringLoadDragSource = "internal" | "external";

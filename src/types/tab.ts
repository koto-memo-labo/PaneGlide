/** 1つのタブが保持する状態 */
export interface TabItem {
  id: string;
  currentPath: string;
  history: string[];
  historyIndex: number;
}

/** フォルダ移動時の履歴更新方法 */
export type NavigateOption =
  | { mode: "push"; suppressError?: boolean }
  | { mode: "replace"; suppressError?: boolean }
  | { mode: "history"; targetIndex: number; suppressError?: boolean };

/** フォルダ移動処理の実行結果 */
export type NavigateResult =
  | { status: "succeeded" }
  | { status: "failed"; error: string }
  | { status: "cancelled" };

/** タブ右クリックメニューの対象 */
export interface TabContextMenuTarget {
  tabId: string;
  path: string;
}

import {
  ClipboardState,
  ExternalClipboardState,
  FileEntry,
} from "../types/file";
import { formatTotalSize } from "../utils/format";

interface StatusBarProps {
  totalCount: number;
  selectedEntries: FileEntry[];
  clipboard: ClipboardState | null;
  externalClipboard: ExternalClipboardState | null;
  showHidden: boolean;
  isToggleHiddenDisabled: boolean;
  onToggleShowHidden: () => void;
}

/** クリップボード状態に応じたステータスバー表示ラベルを生成する */
function formatClipboardLabel(clipboard: ClipboardState): string {
  const targetLabel =
    clipboard.items.length === 1
      ? clipboard.items[0].name
      : `${clipboard.items.length} 個の項目`;

  if (clipboard.mode === "cut") {
    return `切り取り中: ${targetLabel}`;
  }
  return `コピー済み: ${targetLabel} (Escで解除)`;
}

/** 外部コピー状態に応じたステータスバー表示ラベルを生成する */
function formatExternalClipboardLabel(
  externalClipboard: ExternalClipboardState,
): string {
  return `外部からコピー済み: ${externalClipboard.paths.length} 件 (Escで解除)`;
}

/** 項目数と選択中の項目情報・隠しファイル表示トグルを表示する下部ステータスバー */
export function StatusBar({
  totalCount,
  selectedEntries,
  clipboard,
  externalClipboard,
  showHidden,
  isToggleHiddenDisabled,
  onToggleShowHidden,
}: StatusBarProps) {
  const fileEntries = selectedEntries.filter((entry) => !entry.is_dir);
  const totalFileSize = fileEntries.reduce((sum, entry) => sum + entry.size, 0);
  const hasInternalClipboard = clipboard !== null && clipboard.items.length > 0;
  const hasExternalClipboard =
    !hasInternalClipboard &&
    externalClipboard !== null &&
    externalClipboard.paths.length > 0;

  const toggleLabel = showHidden
    ? "隠しファイルを非表示"
    : "隠しファイルを表示";
  const toggleTooltip = `${toggleLabel} (⌘⇧.)`;

  return (
    <footer className="status-bar">
      <span className="status-count">{totalCount} 項目</span>
      {selectedEntries.length > 0 && (
        <span className="status-selected">
          {selectedEntries.length} 個選択中
          {fileEntries.length > 0 && ` (${formatTotalSize(totalFileSize)})`}
        </span>
      )}
      <div className="status-bar-right">
        {hasInternalClipboard && (
          <span className="status-clipboard">
            {formatClipboardLabel(clipboard)}
          </span>
        )}
        {hasExternalClipboard && (
          <span className="status-clipboard">
            {formatExternalClipboardLabel(externalClipboard)}
          </span>
        )}
        <button
          type="button"
          className={`status-hidden-toggle${showHidden ? " active" : ""}`}
          disabled={isToggleHiddenDisabled}
          aria-pressed={showHidden}
          aria-label={toggleLabel}
          title={toggleTooltip}
          onClick={(event) => {
            // ポインター操作後にフォーカスが残り Space 等で誤発火するのを防ぐ
            if (event.detail > 0) {
              event.currentTarget.blur();
            }
            onToggleShowHidden();
          }}
        >
          <svg
            className="status-hidden-toggle-icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            aria-hidden="true"
          >
            {showHidden ? (
              <>
                <path
                  d="M1.5 8C2.9 5.2 5.2 3.75 8 3.75C10.8 3.75 13.1 5.2 14.5 8C13.1 10.8 10.8 12.25 8 12.25C5.2 12.25 2.9 10.8 1.5 8Z"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
                <circle
                  cx="8"
                  cy="8"
                  r="2.1"
                  stroke="currentColor"
                  strokeWidth="1.25"
                />
              </>
            ) : (
              <>
                <path
                  d="M6.4 3.95C6.92 3.82 7.45 3.75 8 3.75C10.8 3.75 13.1 5.2 14.5 8C13.94 9.12 13.19 10.04 12.28 10.74M10.12 11.88C9.46 12.12 8.75 12.25 8 12.25C5.2 12.25 2.9 10.8 1.5 8C2.17 6.66 3.12 5.59 4.28 4.84"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M6.62 6.62A2.1 2.1 0 0 0 9.38 9.38"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
                <path
                  d="M2.25 2.25L13.75 13.75"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
              </>
            )}
          </svg>
        </button>
      </div>
    </footer>
  );
}

import { useEffect, useRef, useState } from "react";
import { ConflictPromptState, ConflictResolution } from "../types/file";

interface ConflictDialogProps {
  prompt: ConflictPromptState;
  onResolve: (resolution: ConflictResolution) => void;
}

/** コピー・移動時に同名項目が衝突した際の確認モーダルダイアログ */
export function ConflictDialog({ prompt, onResolve }: ConflictDialogProps) {
  const [applyToAll, setApplyToAll] = useState(false);
  const skipButtonRef = useRef<HTMLButtonElement | null>(null);

  const involvesDir = prompt.sourceIsDir || prompt.destIsDir;
  const actionVerb = prompt.mode === "copy" ? "コピー" : "移動";

  useEffect(() => {
    setApplyToAll(false);
    skipButtonRef.current?.focus();
  }, [prompt]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onResolve({ action: "cancel", applyToAll: false });
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onResolve]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        className="conflict-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="conflict-dialog-title"
      >
        <h2 id="conflict-dialog-title" className="conflict-dialog-title">
          {involvesDir ? "同名フォルダの衝突" : "同名ファイルの確認"}
        </h2>

        <p className="conflict-dialog-message">
          {actionVerb}先に同じ名前の項目が既に存在します。
        </p>

        <div className="conflict-dialog-target">{prompt.name}</div>
        <div className="conflict-dialog-path" title={prompt.destPath}>
          {prompt.destPath}
        </div>

        <p className="conflict-dialog-note">
          {involvesDir
            ? "フォルダの上書きは安全のためスキップのみ可能です。"
            : "「上書きする」を選ぶと、既存のファイルをゴミ箱へ移動してから置き換えます。"}
        </p>

        {prompt.remainingCount > 0 && (
          <label className="conflict-checkbox">
            <input
              type="checkbox"
              checked={applyToAll}
              onChange={(event) => setApplyToAll(event.target.checked)}
            />
            <span>以降すべてに適用（残り {prompt.remainingCount} 件）</span>
          </label>
        )}

        <div className="conflict-dialog-actions">
          <button
            type="button"
            className="dialog-button"
            onClick={() => onResolve({ action: "cancel", applyToAll: false })}
          >
            キャンセル
          </button>

          <button
            ref={skipButtonRef}
            type="button"
            className="dialog-button dialog-button-primary"
            onClick={() => onResolve({ action: "skip", applyToAll })}
          >
            スキップ
          </button>

          {!involvesDir && (
            <button
              type="button"
              className="dialog-button dialog-button-danger"
              onClick={() => onResolve({ action: "overwrite", applyToAll })}
            >
              上書きする
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef } from "react";
import { AlertDialogState } from "../types/pane";

interface AlertDialogProps {
  dialog: AlertDialogState;
  onClose: () => void;
}

/** アドレスバー移動失敗時などに表示するエラー・通知モーダルダイアログ */
export function AlertDialog({ dialog, onClose }: AlertDialogProps) {
  const okButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    okButtonRef.current?.focus();
  }, [dialog]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          onClose();
        }
        return;
      }

      if (event.key === "Enter") {
        if (event.isComposing) {
          return;
        }
        // フォーカス中の「OK」ボタン click との二重発火および背面への伝播を防ぐ
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          onClose();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        className="alert-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-message"
      >
        <h2 id="alert-dialog-title" className="alert-dialog-title">
          {dialog.title}
        </h2>

        <p id="alert-dialog-message" className="alert-dialog-message">
          {dialog.message}
        </p>

        <div className="alert-dialog-actions">
          <button
            ref={okButtonRef}
            type="button"
            className="dialog-button dialog-button-primary"
            onClick={onClose}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}

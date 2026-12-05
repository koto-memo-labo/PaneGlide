import { ToastMessage } from "../types/file";

interface ToastProps {
  toast: ToastMessage | null;
}

/** 操作結果や注意喚起を一時的に通知する軽量トーストコンポーネント */
export function Toast({ toast }: ToastProps) {
  if (toast === null) {
    return null;
  }

  return (
    <div
      key={toast.id}
      className={`toast-notification toast-${toast.variant}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {toast.message}
    </div>
  );
}

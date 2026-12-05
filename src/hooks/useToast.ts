import { useCallback, useEffect, useRef, useState } from "react";
import { ToastMessage, ToastVariant } from "../types/file";

const DEFAULT_TOAST_DURATION_MS = 3000;

/** 画面下部の一時的なトースト通知表示を管理するフック */
export function useToast() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const timerRef = useRef<number | null>(null);
  const nextIdRef = useRef<number>(0);

  const clearScheduledTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearToast = useCallback(() => {
    clearScheduledTimer();
    setToast(null);
  }, [clearScheduledTimer]);

  const showToast = useCallback(
    (
      message: string,
      variant: ToastVariant = "info",
      durationMs: number = DEFAULT_TOAST_DURATION_MS,
    ) => {
      clearScheduledTimer();
      nextIdRef.current += 1;
      setToast({
        id: nextIdRef.current,
        message,
        variant,
      });

      if (durationMs > 0) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setToast(null);
        }, durationMs);
      }
    },
    [clearScheduledTimer],
  );

  useEffect(() => {
    return () => {
      clearScheduledTimer();
    };
  }, [clearScheduledTimer]);

  return {
    toast,
    showToast,
    clearToast,
  };
}

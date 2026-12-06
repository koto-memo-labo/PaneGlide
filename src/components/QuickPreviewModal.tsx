import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAppIcons } from "../hooks/useAppIcons";
import { FileEntry } from "../types/file";
import { FilePreview } from "../types/preview";
import { isAppBundle, resolveFileIconKind } from "../utils/fileIcon";
import { formatBytes, formatModified, getFileKind } from "../utils/format";
import { FileEntryIcon } from "./FileEntryIcon";

interface QuickPreviewModalProps {
  entry: FileEntry;
  currentIndex: number;
  totalCount: number;
  canMovePrev: boolean;
  canMoveNext: boolean;
  onClose: () => void;
  onMovePrev: () => void;
  onMoveNext: () => void;
  onOpenWithDefaultApp: (entry: FileEntry) => void;
}

/** Base64 エンコード済み PDF データから Blob URL を生成する */
function createPdfObjectUrl(base64: string): string {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: "application/pdf" });
  return URL.createObjectURL(blob);
}

/** 基本情報のメタデータテーブルを描画する補助コンポーネント */
function EntryMetadataCard({
  entry,
  nativeIconUrl,
  message,
  onOpenWithDefaultApp,
}: {
  entry: FileEntry;
  nativeIconUrl: string | null;
  message: string;
  onOpenWithDefaultApp: (entry: FileEntry) => void;
}) {
  const formattedDate = formatModified(entry.modified);
  const iconKind = resolveFileIconKind(entry.name, entry.is_dir);

  return (
    <div className="quick-preview-unsupported">
      <div className="quick-preview-unsupported-icon" aria-hidden="true">
        <FileEntryIcon
          kind={iconKind}
          size={48}
          nativeIconUrl={nativeIconUrl}
        />
      </div>
      <p className="quick-preview-unsupported-message">{message}</p>

      <dl className="quick-preview-meta-list">
        <div className="quick-preview-meta-row">
          <dt>名前</dt>
          <dd title={entry.name}>{entry.name}</dd>
        </div>
        <div className="quick-preview-meta-row">
          <dt>種類</dt>
          <dd>{getFileKind(entry)}</dd>
        </div>
        <div className="quick-preview-meta-row">
          <dt>サイズ</dt>
          <dd>{entry.is_dir ? "—" : formatBytes(entry.size)}</dd>
        </div>
        <div className="quick-preview-meta-row">
          <dt>更新日時</dt>
          <dd>{formattedDate.length > 0 ? formattedDate : "—"}</dd>
        </div>
      </dl>

      <button
        type="button"
        className="dialog-button dialog-button-primary"
        onClick={() => onOpenWithDefaultApp(entry)}
      >
        既定アプリで開く
      </button>
    </div>
  );
}

/** Space キーで表示する Quick Look 風クイックプレビューモーダル */
export function QuickPreviewModal({
  entry,
  currentIndex,
  totalCount,
  canMovePrev,
  canMoveNext,
  onClose,
  onMovePrev,
  onMoveNext,
  onOpenWithDefaultApp,
}: QuickPreviewModalProps) {
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    if (preview === null || preview.kind !== "pdf") {
      setPdfBlobUrl(null);
      setPdfError(null);
      return;
    }

    let objectUrl: string | null = null;
    try {
      objectUrl = createPdfObjectUrl(preview.data_base64);
      setPdfBlobUrl(objectUrl);
      setPdfError(null);
    } catch {
      setPdfBlobUrl(null);
      setPdfError("PDF データの読み込みに失敗しました");
    }

    return () => {
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [preview]);

  useEffect(() => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setError(null);
    setPreview(null);
    setImageLoadFailed(false);

    const loadPreview = async () => {
      try {
        const result = await invoke<FilePreview>("read_file_preview", {
          path: entry.path,
        });
        if (seq !== requestSeqRef.current) {
          return;
        }
        setPreview(result);
      } catch (err) {
        if (seq === requestSeqRef.current) {
          setError(String(err));
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    };

    void loadPreview();

    return () => {
      requestSeqRef.current += 1;
    };
  }, [entry.path]);

  const formattedDate = formatModified(entry.modified);
  const iconKind = resolveFileIconKind(entry.name, entry.is_dir);
  const appIconTargets = useMemo(
    () =>
      isAppBundle(entry.name, entry.is_dir)
        ? [{ path: entry.path, modified: entry.modified }]
        : [],
    [entry.path, entry.name, entry.is_dir, entry.modified],
  );
  const appIcons = useAppIcons(appIconTargets);
  const nativeIconUrl = appIcons.get(entry.path) ?? null;
  const footerSummaryParts = [
    getFileKind(entry),
    ...(entry.is_dir ? [] : [formatBytes(entry.size)]),
    ...(formattedDate.length > 0 ? [formattedDate] : []),
  ];

  const handleMovePrevClick = () => {
    onMovePrev();
    dialogRef.current?.focus();
  };

  const handleMoveNextClick = () => {
    onMoveNext();
    dialogRef.current?.focus();
  };

  return (
    <div
      className="quick-preview-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        ref={dialogRef}
        className="quick-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-preview-title"
        tabIndex={-1}
      >
        <header className="quick-preview-header">
          <div className="quick-preview-title-group">
            <span className="quick-preview-title-icon" aria-hidden="true">
              <FileEntryIcon
                kind={iconKind}
                size={16}
                nativeIconUrl={nativeIconUrl}
              />
            </span>
            <h2
              id="quick-preview-title"
              className="quick-preview-title"
              title={entry.name}
            >
              {entry.name}
            </h2>
            {currentIndex >= 0 && totalCount > 0 && (
              <span className="quick-preview-counter">
                {currentIndex + 1} / {totalCount}
              </span>
            )}
          </div>

          <div className="quick-preview-header-actions">
            <button
              type="button"
              className="quick-preview-nav-button"
              onClick={handleMovePrevClick}
              disabled={!canMovePrev}
              title="前の項目 (↑ / ←)"
              aria-label="前の項目"
            >
              ‹
            </button>
            <button
              type="button"
              className="quick-preview-nav-button"
              onClick={handleMoveNextClick}
              disabled={!canMoveNext}
              title="次の項目 (↓ / →)"
              aria-label="次の項目"
            >
              ›
            </button>
            <button
              type="button"
              className="dialog-button"
              onClick={() => onOpenWithDefaultApp(entry)}
            >
              既定アプリで開く
            </button>
            <button
              type="button"
              className="quick-preview-close-button"
              onClick={onClose}
              title="閉じる (Space / Esc)"
              aria-label="プレビューを閉じる"
            >
              ✕
            </button>
          </div>
        </header>

        <div className="quick-preview-body">
          {loading ? (
            <div className="quick-preview-loading">読み込み中...</div>
          ) : error !== null ? (
            <EntryMetadataCard
              entry={entry}
              nativeIconUrl={nativeIconUrl}
              message={error}
              onOpenWithDefaultApp={onOpenWithDefaultApp}
            />
          ) : preview === null ? null : preview.kind === "text" ? (
            <>
              {preview.truncated && (
                <div className="quick-preview-notice" role="status">
                  ファイルサイズが大きいため先頭部分のみ表示しています（全体:{" "}
                  {formatBytes(preview.total_size)} / 先頭 200 KB を表示）
                </div>
              )}
              <div className="quick-preview-text-wrapper">
                {preview.content.length === 0 ? (
                  <div className="quick-preview-empty-text">
                    （空のファイル）
                  </div>
                ) : (
                  <pre className="quick-preview-text">{preview.content}</pre>
                )}
              </div>
            </>
          ) : preview.kind === "image" ? (
            imageLoadFailed ? (
              <EntryMetadataCard
                entry={entry}
                nativeIconUrl={nativeIconUrl}
                message="この画像はプレビュー表示できませんでした"
                onOpenWithDefaultApp={onOpenWithDefaultApp}
              />
            ) : (
              <div className="quick-preview-image-wrapper">
                <img
                  className="quick-preview-image"
                  src={preview.data_url}
                  alt={entry.name}
                  onError={() => setImageLoadFailed(true)}
                />
              </div>
            )
          ) : preview.kind === "pdf" ? (
            pdfError !== null ? (
              <EntryMetadataCard
                entry={entry}
                nativeIconUrl={nativeIconUrl}
                message={pdfError}
                onOpenWithDefaultApp={onOpenWithDefaultApp}
              />
            ) : pdfBlobUrl === null ? (
              <div className="quick-preview-loading">読み込み中...</div>
            ) : (
              <div className="quick-preview-pdf-wrapper">
                <iframe
                  className="quick-preview-pdf"
                  src={pdfBlobUrl}
                  title={entry.name}
                />
              </div>
            )
          ) : (
            <EntryMetadataCard
              entry={entry}
              nativeIconUrl={nativeIconUrl}
              message={preview.reason}
              onOpenWithDefaultApp={onOpenWithDefaultApp}
            />
          )}
        </div>

        <footer className="quick-preview-footer">
          <span className="quick-preview-footer-meta">
            {footerSummaryParts.join(" ・ ")}
          </span>
          <span className="quick-preview-footer-hint">
            ↑↓ / ←→ 切替 ・ Space / Esc 閉じる
          </span>
        </footer>
      </div>
    </div>
  );
}

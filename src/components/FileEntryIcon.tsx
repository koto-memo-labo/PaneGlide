import { useState } from "react";
import { FileIconKind } from "../types/file";

interface FileEntryIconProps {
  kind: FileIconKind;
  size?: number;
  className?: string;
  isOpen?: boolean;
  nativeIconUrl?: string | null;
}

/** 折れ耳ドキュメントの共通アウトラインパス */
const DOCUMENT_BODY_PATH =
  "M3.5 2.25H9.25L12.5 5.5V13C12.5 13.41 12.16 13.75 11.75 13.75H3.5C3.09 13.75 2.75 13.41 2.75 13V3C2.75 2.59 3.09 2.25 3.5 2.25Z";
const DOCUMENT_FOLD_PATH = "M9.25 2.25V5.5H12.5";

/** カテゴリに応じた SVG 内部図形を描画する */
function renderIconShape(kind: FileIconKind, isOpen: boolean) {
  switch (kind) {
    case "folder":
      if (isOpen) {
        return (
          <>
            <path
              d="M1.75 4.25C1.75 3.56 2.31 3 3 3H5.9C6.25 3 6.58 3.15 6.81 3.41L7.55 4.25H12.5C13.19 4.25 13.75 4.81 13.75 5.5V6.5H3.7C3.08 6.5 2.53 6.9 2.34 7.49L1.75 9.35V4.25Z"
              fill="currentColor"
              fillOpacity="0.14"
            />
            <path
              d="M2.35 7.45C2.53 6.88 3.06 6.5 3.65 6.5H13.45C14.07 6.5 14.51 7.09 14.34 7.68L13.28 11.93C13.13 12.56 12.57 13 11.93 13H2.8C2.17 13 1.75 12.47 1.75 11.84V9.35L2.35 7.45Z"
              fill="currentColor"
              fillOpacity="0.18"
            />
          </>
        );
      }
      return (
        <path
          d="M1.75 4.25C1.75 3.56 2.31 3 3 3H6.15C6.5 3 6.83 3.15 7.06 3.41L7.85 4.25H13C13.69 4.25 14.25 4.81 14.25 5.5V11.75C14.25 12.44 13.69 13 13 13H3C2.31 13 1.75 12.44 1.75 11.75V4.25Z"
          fill="currentColor"
          fillOpacity="0.14"
        />
      );

    case "image":
      return (
        <>
          <rect
            x="2.25"
            y="2.75"
            width="11.5"
            height="10.5"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <circle cx="5.5" cy="6" r="1.15" fill="currentColor" stroke="none" />
          <path d="M2.5 11.25L6 7.75L8.75 10.5L10.75 8.5L13.5 11.25" />
        </>
      );

    case "pdf":
      return (
        <>
          <path
            d={DOCUMENT_BODY_PATH}
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d={DOCUMENT_FOLD_PATH} />
          <rect
            x="4.5"
            y="7.25"
            width="6.25"
            height="3.75"
            rx="0.75"
            fill="currentColor"
            fillOpacity="0.22"
          />
          <path d="M6 9.15H9.25" />
        </>
      );

    case "text":
      return (
        <>
          <path
            d={DOCUMENT_BODY_PATH}
            fill="currentColor"
            fillOpacity="0.08"
          />
          <path d={DOCUMENT_FOLD_PATH} />
          <path d="M5 7.75H10.25M5 9.75H10.25M5 11.75H8.25" />
        </>
      );

    case "code":
      return (
        <>
          <path
            d={DOCUMENT_BODY_PATH}
            fill="currentColor"
            fillOpacity="0.08"
          />
          <path d={DOCUMENT_FOLD_PATH} />
          <path d="M6.25 8L4.75 9.5L6.25 11M9 8L10.5 9.5L9 11" />
        </>
      );

    case "spreadsheet":
      return (
        <>
          <rect
            x="2.5"
            y="2.75"
            width="11"
            height="10.5"
            rx="1.25"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d="M2.5 6.25H13.5M2.5 9.75H13.5M6.75 6.25V13.25" />
        </>
      );

    case "document":
      return (
        <>
          <path
            d={DOCUMENT_BODY_PATH}
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d={DOCUMENT_FOLD_PATH} />
          <rect
            x="4.75"
            y="6.75"
            width="2.5"
            height="2.25"
            rx="0.4"
            fill="currentColor"
            fillOpacity="0.28"
          />
          <path d="M8.5 7.25H10.5M8.5 9H10.5M4.75 11.25H10.5" />
        </>
      );

    case "presentation":
      return (
        <>
          <rect
            x="2.25"
            y="2.75"
            width="11.5"
            height="8.25"
            rx="1.25"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d="M8 11V13.5M5.25 13.5H10.75" />
          <path d="M5.25 8.5V6.75M8 8.5V5.25M10.75 8.5V6" />
        </>
      );

    case "archive":
      return (
        <>
          <rect
            x="2.75"
            y="2.5"
            width="10.5"
            height="11"
            rx="1.35"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d="M8 2.5V13.5" strokeDasharray="1.4 1.6" />
          <rect
            x="6.75"
            y="6.25"
            width="2.5"
            height="2.75"
            rx="0.5"
            fill="currentColor"
            fillOpacity="0.22"
          />
        </>
      );

    case "video":
      return (
        <>
          <rect
            x="2"
            y="3"
            width="12"
            height="10"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path
            d="M6.5 5.75L10.75 8L6.5 10.25V5.75Z"
            fill="currentColor"
            fillOpacity="0.24"
          />
        </>
      );

    case "audio":
      return (
        <>
          <path d="M6.5 11.25V4.5L12.5 3.25V10" />
          <circle
            cx="4.75"
            cy="11.5"
            r="1.75"
            fill="currentColor"
            fillOpacity="0.18"
          />
          <circle
            cx="10.75"
            cy="10.25"
            r="1.75"
            fill="currentColor"
            fillOpacity="0.18"
          />
        </>
      );

    case "generic":
      return (
        <>
          <path
            d={DOCUMENT_BODY_PATH}
            fill="currentColor"
            fillOpacity="0.06"
          />
          <path d={DOCUMENT_FOLD_PATH} />
        </>
      );
  }
}

/** ファイル・フォルダの種別に応じた共通インライン SVG アイコンまたは .app ネイティブアイコンを描画する */
export function FileEntryIcon({
  kind,
  size = 16,
  className,
  isOpen = false,
  nativeIconUrl = null,
}: FileEntryIconProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const shouldShowNativeIcon =
    typeof nativeIconUrl === "string" &&
    nativeIconUrl.length > 0 &&
    failedUrl !== nativeIconUrl;

  if (shouldShowNativeIcon) {
    const imgClasses = ["app-native-icon", className].filter(Boolean).join(" ");
    return (
      <img
        className={imgClasses}
        src={nativeIconUrl}
        alt=""
        width={size}
        height={size}
        draggable={false}
        aria-hidden="true"
        onError={() => setFailedUrl(nativeIconUrl)}
      />
    );
  }

  const classes = ["file-entry-icon", `file-entry-icon--${kind}`, className]
    .filter(Boolean)
    .join(" ");

  return (
    <svg
      className={classes}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {renderIconShape(kind, isOpen)}
    </svg>
  );
}

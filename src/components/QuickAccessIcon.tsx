import { QuickAccessEntry } from "../types/file";

interface QuickAccessIconProps {
  item: QuickAccessEntry;
}

/** クイックアクセス項目ごとのインライン SVG アイコンを描画する */
export function QuickAccessIcon({ item }: QuickAccessIconProps) {
  if (item.isCustom) {
    return (
      <svg
        className="sidebar-quick-icon"
        viewBox="0 0 16 16"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M1.75 4.25C1.75 3.56 2.31 3 3 3H6.15C6.5 3 6.83 3.15 7.06 3.41L7.85 4.25H13C13.69 4.25 14.25 4.81 14.25 5.5V11.75C14.25 12.44 13.69 13 13 13H3C2.31 13 1.75 12.44 1.75 11.75V4.25Z" />
      </svg>
    );
  }

  switch (item.id) {
    case "home":
      return (
        <svg
          className="sidebar-quick-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.25 7.5L8 2.5L13.75 7.5" />
          <path d="M3.75 6.25V13C3.75 13.41 4.09 13.75 4.5 13.75H11.5C11.91 13.75 12.25 13.41 12.25 13V6.25" />
          <path d="M6.5 13.75V9.75C6.5 9.34 6.84 9 7.25 9H8.75C9.16 9 9.5 9.34 9.5 9.75V13.75" />
        </svg>
      );
    case "desktop":
      return (
        <svg
          className="sidebar-quick-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2" y="2.75" width="12" height="8.25" rx="1.25" />
          <path d="M8 11V13.5M5.25 13.5H10.75" />
        </svg>
      );
    case "downloads":
      return (
        <svg
          className="sidebar-quick-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 2.5V10.25M5.25 7.75L8 10.5L10.75 7.75" />
          <path d="M2.5 11V12.5C2.5 13.05 2.95 13.5 3.5 13.5H12.5C13.05 13.5 13.5 13.05 13.5 12.5V11" />
        </svg>
      );
    case "documents":
      return (
        <svg
          className="sidebar-quick-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 2.25H9.25L12.5 5.5V13C12.5 13.41 12.16 13.75 11.75 13.75H3.5C3.09 13.75 2.75 13.41 2.75 13V3C2.75 2.59 3.09 2.25 3.5 2.25Z" />
          <path d="M9.25 2.25V5.5H12.5" />
          <path d="M5.25 8.25H10M5.25 10.75H10" />
        </svg>
      );
    case "applications":
      return (
        <svg
          className="sidebar-quick-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
          <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
          <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
          <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
        </svg>
      );
  }
}

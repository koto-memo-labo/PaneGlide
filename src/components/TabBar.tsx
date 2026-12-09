import {
  MouseEvent as ReactMouseEvent,
  ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PaneId } from "../types/pane";
import { TabItem } from "../types/tab";

interface TabBarProps {
  paneId: PaneId;
  tabs: TabItem[];
  activeTabId: string;
  homePath: string;
  contextTabId: string | null;
  springLoadTabId: string | null;
  isTabListOpen: boolean;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onCloseTab: (tabId: string) => void;
  onToggleTabList: () => void;
  onCloseTabList: () => void;
  onTabContextMenu: (
    event: ReactMouseEvent<HTMLDivElement>,
    tab: TabItem,
  ) => void;
  trailingAction?: ReactNode;
}

const SCROLL_EPSILON = 1;
const VIEWPORT_PADDING = 8;
const DROPDOWN_GAP = 4;

/** 末尾スラッシュを正規化する（ルート "/" は維持） */
function normalizePath(path: string): string {
  if (path.length > 1 && path.endsWith("/")) {
    return path.replace(/\/+$/, "") || "/";
  }
  return path;
}

/** パスからタブ表示用のフォルダ名を算出する */
function getTabLabel(path: string, homePath: string): string {
  if (path.length === 0) {
    return "";
  }

  const normalizedPath = normalizePath(path);
  if (normalizedPath === "/") {
    return "Macintosh HD";
  }

  const normalizedHome = normalizePath(homePath);
  if (normalizedHome.length > 0 && normalizedPath === normalizedHome) {
    return "ホーム";
  }

  const lastSlash = normalizedPath.lastIndexOf("/");
  if (lastSlash < 0) {
    return normalizedPath;
  }

  const folderName = normalizedPath.slice(lastSlash + 1);
  return folderName.length > 0 ? folderName : normalizedPath;
}

/** メイン画面上部に配置するタブバーコンポーネント */
export function TabBar({
  paneId,
  tabs,
  activeTabId,
  homePath,
  contextTabId,
  springLoadTabId,
  isTabListOpen,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onToggleTabList,
  onCloseTabList,
  onTabContextMenu,
  trailingAction,
}: TabBarProps) {
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const tabListTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const [overflowState, setOverflowState] = useState({
    canScrollLeft: false,
    canScrollRight: false,
  });
  const [dropdownPosition, setDropdownPosition] = useState({
    left: 0,
    top: 0,
  });

  const canCloseTab = tabs.length > 1;
  const hasOverflow =
    overflowState.canScrollLeft || overflowState.canScrollRight;

  const updateOverflowState = useCallback(() => {
    const element = tabListRef.current;
    if (element === null) {
      return;
    }

    const nextLeft = element.scrollLeft > SCROLL_EPSILON;
    const nextRight =
      element.scrollWidth - element.clientWidth - element.scrollLeft >
      SCROLL_EPSILON;

    setOverflowState((prev) =>
      prev.canScrollLeft === nextLeft && prev.canScrollRight === nextRight
        ? prev
        : { canScrollLeft: nextLeft, canScrollRight: nextRight },
    );
  }, []);

  useEffect(() => {
    const element = tabListRef.current;
    if (element === null) {
      return;
    }

    updateOverflowState();

    const handleScroll = () => {
      updateOverflowState();
    };

    // 縦ホイール入力を横スクロールへ変換しつつ、トラックパッドの横スワイプは妨げない
    const handleWheel = (event: WheelEvent) => {
      if (element.scrollWidth <= element.clientWidth) {
        return;
      }
      if (
        event.deltaY === 0 ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX)
      ) {
        return;
      }

      let deltaPx = event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        deltaPx *= 16;
      } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        deltaPx *= element.clientWidth;
      }

      event.preventDefault();
      const maxScroll = element.scrollWidth - element.clientWidth;
      element.scrollLeft = Math.min(
        maxScroll,
        Math.max(0, element.scrollLeft + deltaPx),
      );
      updateOverflowState();
    };

    const resizeObserver = new ResizeObserver(() => {
      updateOverflowState();
    });
    resizeObserver.observe(element);

    element.addEventListener("scroll", handleScroll, { passive: true });
    element.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("resize", updateOverflowState);

    return () => {
      resizeObserver.disconnect();
      element.removeEventListener("scroll", handleScroll);
      element.removeEventListener("wheel", handleWheel);
      window.removeEventListener("resize", updateOverflowState);
    };
  }, [updateOverflowState]);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
    });

    const rafId = window.requestAnimationFrame(() => {
      updateOverflowState();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [activeTabId, tabs, updateOverflowState]);

  useLayoutEffect(() => {
    if (!isTabListOpen) {
      return;
    }

    const trigger = tabListTriggerRef.current;
    const dropdown = dropdownRef.current;
    if (trigger === null || dropdown === null) {
      return;
    }

    const triggerRect = trigger.getBoundingClientRect();
    const dropdownRect = dropdown.getBoundingClientRect();

    const maxLeft = Math.max(
      VIEWPORT_PADDING,
      window.innerWidth - dropdownRect.width - VIEWPORT_PADDING,
    );
    const preferredLeft = triggerRect.right - dropdownRect.width;
    const left = Math.min(Math.max(VIEWPORT_PADDING, preferredLeft), maxLeft);

    const maxTop = Math.max(
      VIEWPORT_PADDING,
      window.innerHeight - dropdownRect.height - VIEWPORT_PADDING,
    );
    const belowTop = triggerRect.bottom + DROPDOWN_GAP;
    const aboveTop = triggerRect.top - dropdownRect.height - DROPDOWN_GAP;
    const preferredTop =
      belowTop <= maxTop || aboveTop < VIEWPORT_PADDING ? belowTop : aboveTop;
    const top = Math.min(Math.max(VIEWPORT_PADDING, preferredTop), maxTop);

    setDropdownPosition({ left, top });
  }, [isTabListOpen, tabs]);

  useEffect(() => {
    if (!isTabListOpen) {
      return;
    }

    const isInsideDropdownOrTrigger = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) {
        return false;
      }
      return (
        (dropdownRef.current !== null &&
          dropdownRef.current.contains(target)) ||
        (tabListTriggerRef.current !== null &&
          tabListTriggerRef.current.contains(target))
      );
    };

    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (isInsideDropdownOrTrigger(event.target)) {
        return;
      }
      onCloseTabList();
    };

    const handleContextMenuOutside = (event: globalThis.MouseEvent) => {
      if (isInsideDropdownOrTrigger(event.target)) {
        return;
      }
      onCloseTabList();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseTabList();
      }
    };

    const handleScroll = (event: Event) => {
      if (
        dropdownRef.current !== null &&
        event.target instanceof Node &&
        dropdownRef.current.contains(event.target)
      ) {
        return;
      }
      onCloseTabList();
    };

    const handleClose = () => {
      onCloseTabList();
    };

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("contextmenu", handleContextMenuOutside, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleClose);
    window.addEventListener("blur", handleClose);
    window.addEventListener("scroll", handleScroll, true);

    return () => {
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("contextmenu", handleContextMenuOutside, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleClose);
      window.removeEventListener("blur", handleClose);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [isTabListOpen, onCloseTabList]);

  const scrollTabsBy = useCallback((direction: "left" | "right") => {
    const element = tabListRef.current;
    if (element === null) {
      return;
    }
    const step = Math.max(120, Math.round(element.clientWidth * 0.6));
    element.scrollBy({
      left: direction === "left" ? -step : step,
      behavior: "smooth",
    });
  }, []);

  const hasSpringLoadTarget =
    springLoadTabId !== null &&
    springLoadTabId !== activeTabId &&
    tabs.some((tab) => tab.id === springLoadTabId);

  const scrollWrapperClassName = [
    "tab-scroll-wrapper",
    overflowState.canScrollLeft ? "can-scroll-left" : "",
    overflowState.canScrollRight ? "can-scroll-right" : "",
    hasSpringLoadTarget ? "has-spring-load-target" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className="tab-bar"
      role="tablist"
      aria-label="開いているタブ"
      onContextMenu={(event) => event.preventDefault()}
    >
      {hasOverflow && (
        <button
          type="button"
          className="tab-scroll-button"
          disabled={!overflowState.canScrollLeft}
          onClick={() => scrollTabsBy("left")}
          title="左へスクロール"
          aria-label="タブを左へスクロール"
        >
          ‹
        </button>
      )}

      <div className={scrollWrapperClassName}>
        <div ref={tabListRef} className="tab-list">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isContextTarget = tab.id === contextTabId;
            const isSpringLoadTarget = !isActive && tab.id === springLoadTabId;
            const label = getTabLabel(tab.currentPath, homePath);
            const tabClassName = [
              "tab-item",
              isActive ? "active" : "",
              isContextTarget ? "context-target" : "",
              isSpringLoadTarget ? "spring-load-target" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <div
                key={tab.id}
                ref={isActive ? activeTabRef : null}
                role="tab"
                aria-selected={isActive}
                className={tabClassName}
                title={tab.currentPath}
                data-tab-switch-pane-id={paneId}
                data-tab-switch-tab-id={tab.id}
                data-tab-switch-active={isActive ? "true" : "false"}
                onClick={() => onSelectTab(tab.id)}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                  }
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    if (canCloseTab) {
                      onCloseTab(tab.id);
                    }
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onTabContextMenu(event, tab);
                }}
              >
                <span className="tab-icon" aria-hidden="true">
                  📁
                </span>
                <span className="tab-title">{label}</span>
                <button
                  type="button"
                  className="tab-close"
                  data-tab-switch-ignore="true"
                  disabled={!canCloseTab}
                  title={canCloseTab ? "タブを閉じる (⌘W)" : undefined}
                  aria-label={`${label || "タブ"} を閉じる`}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                  }}
                  onAuxClick={(event) => {
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (canCloseTab) {
                      onCloseTab(tab.id);
                    }
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {hasOverflow && (
        <button
          type="button"
          className="tab-scroll-button"
          disabled={!overflowState.canScrollRight}
          onClick={() => scrollTabsBy("right")}
          title="右へスクロール"
          aria-label="タブを右へスクロール"
        >
          ›
        </button>
      )}

      <button
        type="button"
        className="tab-add-button"
        onClick={onAddTab}
        disabled={tabs.length === 0}
        title="新しいタブを開く (⌘T)"
        aria-label="新しいタブを開く"
      >
        +
      </button>

      <button
        ref={tabListTriggerRef}
        type="button"
        className={`tab-list-menu-button${isTabListOpen ? " open" : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          onToggleTabList();
        }}
        disabled={tabs.length === 0}
        aria-expanded={isTabListOpen}
        aria-haspopup="menu"
        title={`開いているタブ一覧 (${tabs.length} 件)`}
        aria-label={`開いているタブ一覧 (${tabs.length} 件)`}
      >
        <span className="tab-list-menu-count">{tabs.length}</span>
        <span className="tab-list-menu-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {trailingAction}

      {isTabListOpen && (
        <div
          ref={dropdownRef}
          className="tab-list-dropdown"
          style={{
            left: `${dropdownPosition.left}px`,
            top: `${dropdownPosition.top}px`,
          }}
          role="menu"
          aria-label="開いているタブの一覧"
          onContextMenu={(event) => event.preventDefault()}
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const label = getTabLabel(tab.currentPath, homePath);

            return (
              <div
                key={tab.id}
                className={`tab-list-dropdown-row${isActive ? " active" : ""}`}
              >
                <button
                  type="button"
                  className="tab-list-dropdown-select"
                  role="menuitem"
                  aria-current={isActive ? "true" : undefined}
                  title={tab.currentPath}
                  onClick={() => {
                    onSelectTab(tab.id);
                    onCloseTabList();
                  }}
                >
                  <span className="tab-list-dropdown-check" aria-hidden="true">
                    {isActive ? "✓" : ""}
                  </span>
                  <span className="tab-list-dropdown-icon" aria-hidden="true">
                    📁
                  </span>
                  <span className="tab-list-dropdown-label">{label}</span>
                </button>
                <button
                  type="button"
                  className="tab-list-dropdown-close"
                  disabled={!canCloseTab}
                  title={canCloseTab ? "タブを閉じる" : undefined}
                  aria-label={`${label || "タブ"} を閉じる`}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (canCloseTab) {
                      onCloseTab(tab.id);
                    }
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

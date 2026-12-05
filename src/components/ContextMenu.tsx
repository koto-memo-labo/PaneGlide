import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ContextMenuItem } from "../types/file";

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const VIEWPORT_PADDING = 8;

/** ファイル一覧（行・余白・列ヘッダー）・左サイドバー・タブバー・アドレスバー用のカスタム右クリックメニュー */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) {
      setPosition({ left: x, top: y });
      return;
    }

    const rect = element.getBoundingClientRect();
    const maxLeft = Math.max(
      VIEWPORT_PADDING,
      window.innerWidth - rect.width - VIEWPORT_PADDING,
    );
    const maxTop = Math.max(
      VIEWPORT_PADDING,
      window.innerHeight - rect.height - VIEWPORT_PADDING,
    );

    setPosition({
      left: Math.min(Math.max(VIEWPORT_PADDING, x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_PADDING, y), maxTop),
    });
  }, [x, y, items]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        menuRef.current.contains(event.target)
      ) {
        return;
      }
      onClose();
    };

    const handleContextMenuOutside = (event: MouseEvent) => {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        menuRef.current.contains(event.target)
      ) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    const handleClose = () => {
      onClose();
    };

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("contextmenu", handleContextMenuOutside, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleClose);
    window.addEventListener("blur", handleClose);
    window.addEventListener("scroll", handleClose, true);

    return () => {
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("contextmenu", handleContextMenuOutside, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleClose);
      window.removeEventListener("blur", handleClose);
      window.removeEventListener("scroll", handleClose, true);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => {
        if (item.type === "separator") {
          return <div key={item.id} className="context-menu-separator" role="separator" />;
        }

        const className = [
          "context-menu-item",
          item.danger ? "danger" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <button
            key={item.id}
            type="button"
            className={className}
            disabled={item.disabled}
            role="menuitem"
            onClick={() => {
              if (item.disabled) {
                return;
              }
              item.onSelect();
              onClose();
            }}
          >
            <span className="context-menu-label">{item.label}</span>
            {item.shortcut !== undefined && (
              <span className="context-menu-shortcut">{item.shortcut}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

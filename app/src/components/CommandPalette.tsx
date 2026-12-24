import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon, type IconName } from "./Icon";
import { Modal } from "./Modal";

export interface CommandPaletteItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  /** The shortcut that does the same. */
  keys?: string;
  icon?: IconName;
  disabled?: boolean;
  disabledReason?: string;
  run: () => void;
}

interface CommandPaletteProps {
  items: CommandPaletteItem[];
  onClose: () => void;
}

export function CommandPalette({ items, onClose }: CommandPaletteProps) {
  const titleId = useId();
  const [query, setQuery] = useState("");
  // By id: the list changes under an open palette when a job starts or ends.
  const [activeId, setActiveId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const haystack = [item.label, item.group, item.hint, item.keys, item.disabledReason]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [items, query]);
  const enabled = filtered.filter((item) => !item.disabled);
  const active = enabled.find((item) => item.id === activeId) ?? enabled[0];

  // Only the keyboard scrolls the list. The app renders again every second or two
  // while a job runs, and that must not undo the scrolling of the user.
  const scrollTo = useRef<string | null>(null);
  useEffect(() => {
    if (scrollTo.current === null) return;
    [...(listRef.current?.querySelectorAll<HTMLElement>("[data-command]") ?? [])]
      .find((node) => node.dataset.command === scrollTo.current)
      ?.scrollIntoView({ block: "nearest" });
    scrollTo.current = null;
  }, [activeId]);
  const moveTo = (item: CommandPaletteItem | undefined) => {
    if (!item) return;
    scrollTo.current = item.id;
    setActiveId(item.id);
  };

  const runItem = (item: CommandPaletteItem | undefined) => {
    if (!item || item.disabled) return;
    onClose();
    window.setTimeout(item.run, 0);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!active) return;
    const at = enabled.indexOf(active);
    const target: Record<string, number> = {
      ArrowDown: (at + 1) % enabled.length,
      ArrowUp: (at - 1 + enabled.length) % enabled.length,
      Home: 0,
      End: enabled.length - 1,
    };
    if (event.key in target) {
      event.preventDefault();
      moveTo(enabled[target[event.key]]);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runItem(active);
    }
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose} className="command-modal">
      <div className="commandhead">
        <Icon name="command" size={15} />
        <input
          className="commandinput"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveId(null);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
          onKeyDown={handleKeyDown}
          placeholder="Type a command or film…"
          aria-label="Search commands"
          aria-controls="command-results"
          spellCheck={false}
          data-autofocus
        />
        <kbd>Esc</kbd>
      </div>
      <h2 id={titleId} className="sr-only">
        Command palette
      </h2>
      <div ref={listRef} className="commandlist" id="command-results" role="list">
        {filtered.length ? (
          filtered.map((item, index) => {
            const showGroup = index === 0 || filtered[index - 1].group !== item.group;
            const isActive = item === active;
            return (
              <div key={item.id}>
                {showGroup ? <div className="commandgroup">{item.group}</div> : null}
                <button
                  type="button"
                  data-command={item.id}
                  className={`commanditem${isActive ? " active" : ""}${item.disabled ? " disabled" : ""}`}
                  disabled={item.disabled}
                  title={item.disabled ? item.disabledReason : item.hint}
                  // Not mouseenter: that also fires when the list moves under a still pointer.
                  onMouseMove={() => {
                    if (!isActive && !item.disabled) setActiveId(item.id);
                  }}
                  onClick={() => runItem(item)}
                >
                  {item.icon ? <Icon name={item.icon} size={14} /> : null}
                  <span className="commandlabel">{item.label}</span>
                  {item.hint ? <span className="commandhint">{item.hint}</span> : null}
                  {item.keys ? <kbd className="commandkeys">{item.keys}</kbd> : null}
                </button>
              </div>
            );
          })
        ) : (
          <div className="commandempty">No commands match “{query.trim()}”.</div>
        )}
      </div>
      <div className="commandfoot">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> navigate
        </span>
        <span>
          <kbd>Enter</kbd> run
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </Modal>
  );
}

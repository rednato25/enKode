import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../lib/cx";

export interface Suggestion {
  value: string;
  detail?: string;
}

interface SuggestInputProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly Suggestion[];
  onPick: (option: Suggestion) => void;
  /** Enter on text that is not one of the options. */
  onSubmit?: (text: string) => void;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
  label: string;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  id?: string;
  title?: string;
  disabled?: boolean;
  /** data-field of the input, for moving between rows. */
  field?: string;
  /** For a field in a table or dialog that would cut off the list. The input gets only `inputClassName`. */
  floating?: boolean;
  /** Replaces the plain search; gives the best option first. */
  search?: (options: readonly Suggestion[], text: string) => readonly Suggestion[];
  /** While typing, Enter takes the first result when this says it is the one meant. */
  isMatch?: (option: Suggestion, text: string) => boolean;
  /** Ctrl keys, and Enter when it picks nothing. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

const MAX_OPTIONS = 8;
const LIST_HEIGHT = 230;
const LIST_WIDTH = 380;

/** Text field with a list of values used before. Typing anything else is always possible. */
export function SuggestInput({
  value,
  onChange,
  options,
  onPick,
  onSubmit,
  onPaste,
  label,
  placeholder,
  className,
  inputClassName,
  id,
  title,
  disabled,
  field,
  floating,
  search,
  isMatch,
  onKeyDown: onOtherKey,
}: SuggestInputProps) {
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [above, setAbove] = useState(false);
  const [place, setPlace] = useState<CSSProperties>();

  const visible = useMemo(() => {
    if (search) return search(options, typed ? value : "").slice(0, MAX_OPTIONS);
    const words = typed ? value.toLowerCase().split(/\s+/).filter(Boolean) : [];
    return options
      .filter((option) => {
        const text = `${option.value} ${option.detail ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .slice(0, MAX_OPTIONS);
  }, [options, search, typed, value]);
  const shown = open && visible.length > 0;
  const current = active < 0 && typed && value.trim() && visible.length && isMatch?.(visible[0], value) ? 0 : active;

  useEffect(() => {
    if (!floating || !shown) return;
    const follow = () => {
      const box = boxRef.current?.getBoundingClientRect();
      if (!box) return;
      const up = window.innerHeight - box.bottom < LIST_HEIGHT && box.top > window.innerHeight - box.bottom;
      const width = Math.min(Math.max(LIST_WIDTH, box.width), window.innerWidth - 16);
      setPlace({
        width,
        left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
        ...(up ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
      });
    };
    follow();
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [floating, shown]);

  const show = () => {
    const box = boxRef.current?.getBoundingClientRect();
    const scroller = boxRef.current?.closest(".screen-scroll")?.getBoundingClientRect();
    if (box && scroller) {
      const below = scroller.bottom - box.bottom;
      setAbove(below < 230 && box.top - scroller.top > below);
    }
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
    setTyped(false);
  };
  const pick = (option: Suggestion) => {
    onPick(option);
    close();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.altKey || event.ctrlKey) {
      onOtherKey?.(event);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        show();
        return;
      }
      if (!visible.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(current < 0 && step < 0 ? visible.length - 1 : (current + step + visible.length) % visible.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown && current >= 0) pick(visible[current]);
      else {
        if (value.trim()) onSubmit?.(value);
        close();
        onOtherKey?.(event);
      }
    } else if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  };

  const list = shown ? (
    <ul
      className={cx("suggestlist", floating ? "floating" : above && "above")}
      style={floating ? (place ?? { visibility: "hidden" }) : undefined}
      id={listId}
      role="listbox"
      aria-label={`${label}: ${search ? "suggestions" : "used before"}`}
      // In a portal a click still reaches the row around the field.
      onClick={(event) => event.stopPropagation()}
    >
      {visible.map((option, index) => (
        <li
          key={option.value}
          id={`${listId}-${index}`}
          role="option"
          aria-selected={index === current}
          className={cx(index === current && "active")}
          // Keep the focus in the field: blur would close the list before the click.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setActive(index)}
          onClick={() => pick(option)}
        >
          <span title={option.value}>{option.value}</span>
          {option.detail ? <small>{option.detail}</small> : null}
        </li>
      ))}
    </ul>
  ) : null;

  return (
    <div className={cx("suggest", className)} ref={boxRef}>
      <input
        id={id}
        className={cx(!floating && "dinput", inputClassName)}
        title={title}
        disabled={disabled}
        data-field={field}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && current >= 0 ? `${listId}-${current}` : undefined}
        autoComplete="off"
        spellCheck={false}
        onFocus={(event) => {
          // Typing searches anew instead of adding to the old value.
          if (floating) event.target.select();
          show();
        }}
        onClick={() => {
          if (!open) show();
        }}
        onBlur={close}
        onPaste={onPaste}
        onChange={(event) => {
          setTyped(true);
          setActive(-1);
          onChange(event.target.value);
          if (!open) show();
        }}
        onKeyDown={onKeyDown}
      />
      {floating ? list && createPortal(list, document.body) : list}
    </div>
  );
}

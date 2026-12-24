import { useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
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
}

const MAX_OPTIONS = 8;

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
}: SuggestInputProps) {
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [above, setAbove] = useState(false);

  const visible = useMemo(() => {
    const words = typed ? value.toLowerCase().split(/\s+/).filter(Boolean) : [];
    return options
      .filter((option) => {
        const text = `${option.value} ${option.detail ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .slice(0, MAX_OPTIONS);
  }, [options, typed, value]);
  const shown = open && visible.length > 0;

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
    if (event.altKey || event.ctrlKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        show();
        return;
      }
      if (!visible.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) => (current < 0 && step < 0 ? visible.length - 1 : (current + step + visible.length) % visible.length));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown && active >= 0) pick(visible[active]);
      else {
        if (value.trim()) onSubmit?.(value);
        close();
      }
    } else if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  };

  return (
    <div className={cx("suggest", className)} ref={boxRef}>
      <input
        className={cx("dinput", inputClassName)}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        onFocus={show}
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
      {shown ? (
        <ul className={cx("suggestlist", above && "above")} id={listId} role="listbox" aria-label={`${label}: used before`}>
          {visible.map((option, index) => (
            <li
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={cx(index === active && "active")}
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
      ) : null}
    </div>
  );
}

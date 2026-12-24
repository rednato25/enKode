import { cx } from "../lib/cx";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label?: string;
  title?: string;
}

interface SegmentedProps<T extends string> {
  options: (T | SegmentedOption<T>)[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
}

export function Segmented<T extends string>({ options, value, onChange, label }: SegmentedProps<T>) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => {
        const item: SegmentedOption<T> =
          typeof option === "string" ? { value: option, label: option } : option;
        return (
          <button
            key={item.value}
            type="button"
            className={cx(item.value === value && "on")}
            aria-pressed={item.value === value}
            title={item.title}
            onClick={() => onChange(item.value)}
          >
            {item.label ?? item.value}
          </button>
        );
      })}
    </div>
  );
}

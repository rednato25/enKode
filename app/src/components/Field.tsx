import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { Icon } from "./Icon";

interface FieldProps {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
  title?: string;
  info?: string;
}

export function Field({ label, htmlFor, children, className, title, info }: FieldProps) {
  return (
    <div className={cx("field", className)}>
      <label htmlFor={htmlFor} title={title}>
        {label}
        {info ? (
          <span
            className="fieldinfo"
            data-info={info}
            aria-label={info}
            role="img"
            tabIndex={0}
          >
            <Icon name="info" size={12} />
          </span>
        ) : null}
      </label>
      {children}
    </div>
  );
}

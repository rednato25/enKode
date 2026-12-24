import type { ReactNode } from "react";
import { cx } from "../lib/cx";

interface TooltipProps {
  label: string;
  children: ReactNode;
  className?: string;
}

export function Tooltip({ label, children, className }: TooltipProps) {
  return (
    <span className={cx("tip", className)} data-tooltip={label}>
      {children}
    </span>
  );
}

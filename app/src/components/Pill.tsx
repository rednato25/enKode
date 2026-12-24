import type { ReactNode } from "react";
import { cx } from "../lib/cx";

interface PillProps {
  children: ReactNode;
  tone?: "ok" | "run" | "neutral" | "bad";
  icon?: ReactNode;
  className?: string;
  title?: string;
}

export function Pill({ children, tone = "neutral", icon, className, title }: PillProps) {
  return (
    <span className={cx("pill", tone, className)} title={title}>
      {icon}
      {children}
    </span>
  );
}

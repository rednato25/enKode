import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { Icon, type IconName } from "./Icon";

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: IconName;
  compact?: boolean;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon = "film",
  compact = false,
  action,
  className,
}: EmptyStateProps) {
  const Title = compact ? "p" : "h2";

  return (
    <div className={cx("empty-state", compact && "compact", className)}>
      <div className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={compact ? 15 : 20} />
      </div>
      <Title className="empty-title">{title}</Title>
      {description ? <p className="empty-description">{description}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

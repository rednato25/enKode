import type { TabKey } from "../data/types";

export interface TabItem {
  key: TabKey;
  label: string;
  count?: number;
  dirty?: boolean;
}

interface TabsProps {
  tabs: TabItem[];
  active: TabKey;
  onSelect: (key: TabKey) => void;
}

export function Tabs({ tabs, active, onSelect }: TabsProps) {
  return (
    <nav className="tabs" aria-label="Film sections">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          className={`tab${tab.key === active ? " active" : ""}`}
          aria-current={tab.key === active ? "page" : undefined}
          onClick={() => onSelect(tab.key)}
        >
          {tab.label}
          {typeof tab.count === "number" ? <span className="cnt">{tab.count}</span> : null}
          {tab.dirty ? (
            <span className="tab-dirty" role="img" aria-label="Unsaved changes" title="Unsaved changes" />
          ) : null}
        </button>
      ))}
    </nav>
  );
}

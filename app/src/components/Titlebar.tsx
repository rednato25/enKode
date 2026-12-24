import {
  useEffect,
  forwardRef,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { BridgeSettings } from "../lib/settings";
import type { EngineStatus } from "../lib/engine";
import { cx } from "../lib/cx";
import { engineChipModel, queueChipSummary, NOT_SET_UP, toolsChipModel, type TopbarTone } from "../lib/topbar";
import type { ToolUpdate } from "../lib/toolUpdates";
import { runWindowAction } from "../lib/windowActions";
import { Icon, type IconName } from "./Icon";
import { Tooltip } from "./Tooltip";
import { TopbarDetails, useX265Probe } from "./TopbarDetails";

interface TitlebarChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: TopbarTone;
  active?: boolean;
  details?: boolean;
  icon?: IconName;
  noDot?: boolean;
  count?: number;
  /** Something here needs a decision. */
  alert?: boolean;
  /** Something new, without hurry. */
  news?: boolean;
  children: ReactNode;
}

/**
 * The single chip primitive for the title bar. Status chips carry a dot and
 * open details; navigation chips carry an icon/count and perform an action.
 */
export const TitlebarChip = forwardRef<HTMLButtonElement, TitlebarChipProps>(
  function TitlebarChip(
    {
      tone = "neutral",
      active = false,
      details = false,
      icon,
      noDot = false,
      count,
      alert = false,
      news = false,
      children,
      className,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        className={cx("tbchip", active && "active", details && "has-details", className)}
        {...props}
      >
        {icon ? <Icon name={icon} size={12} /> : noDot ? null : <span className="dot" data-tone={tone} aria-hidden="true" />}
        <span>{children}</span>
        {typeof count === "number" && count > 0 ? <span className="tbnum">{count}</span> : null}
        {alert ? <span className="dot" data-tone="bad" aria-hidden="true" /> : null}
        {news ? <span className="dot" data-tone="news" aria-hidden="true" /> : null}
        {details ? <Icon name="chevron" size={11} className="tbchevron" /> : null}
      </button>
    );
  },
);

interface TitlebarProps {
  context: string;
  onSettings: () => void;
  onVsView?: () => void;
  onBatch?: () => void;
  batchOpen?: boolean;
  onQueue?: () => void;
  queueCount?: number;
  queueOpen?: boolean;
  queuePaused?: boolean;
  queueRunning?: boolean;
  /** Failed queue entries that wait for a decision. */
  queueFailed?: number;
  onTracker?: () => void;
  trackerOpen?: boolean;
  onJobs?: () => void;
  jobsOpen?: boolean;
  jobsRunning?: boolean;
  onCommands?: () => void;
  inert?: boolean;
  engine?: EngineStatus;
  engineLoading?: boolean;
  onReloadEngine?: () => void;
  settings?: BridgeSettings;
  toolDetailsEnabled?: boolean;
  toolUpdates?: ToolUpdate[];
  onOpenSettingsTab?: (tab: "paths" | "dependencies" | "about") => void;
}

type DetailId = "engine" | "x265" | null;

export function Titlebar({
  context,
  onSettings,
  onVsView,
  onBatch,
  batchOpen = false,
  onQueue,
  queueCount = 0,
  queueOpen = false,
  queuePaused = false,
  queueRunning = false,
  queueFailed = 0,
  onTracker,
  trackerOpen = false,
  onJobs,
  jobsOpen = false,
  jobsRunning = false,
  onCommands,
  inert = false,
  engine,
  engineLoading = false,
  onReloadEngine,
  settings,
  toolDetailsEnabled = false,
  toolUpdates = [],
  onOpenSettingsTab,
}: TitlebarProps) {
  const [detail, setDetail] = useState<DetailId>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const wasLoading = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLButtonElement>(null);
  const x265 = useX265Probe(settings, toolDetailsEnabled);
  const engineModel = engineChipModel(
    engine?.info ?? null,
    Boolean(engine?.ready),
    engineLoading,
    engine?.issues[0] ?? engine?.error ?? undefined,
  );
  const queueModel = queueChipSummary(queueCount, queueRunning, queuePaused, queueFailed);
  const tools = settings && !settings.filmPy ? NOT_SET_UP : toolsChipModel(engineModel, x265.status, toolUpdates.length);

  useEffect(() => {
    if (engineLoading) {
      wasLoading.current = true;
      return;
    }
    if (wasLoading.current) {
      wasLoading.current = false;
      setLastCheckedAt(Date.now());
    }
  }, [engineLoading]);

  useEffect(() => {
    if (!detail) return;
    const trigger = toolsRef.current;
    const frame = window.requestAnimationFrame(() => panelRef.current?.focus());
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (trigger?.contains(target)) return;
      setDetail(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setDetail(null);
      trigger?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [detail]);

  useEffect(() => {
    if (inert) setDetail(null);
  }, [inert]);

  const closeDetail = () => {
    setDetail(null);
    toolsRef.current?.focus();
  };

  const handleMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, .tbdetails")) return;
    void runWindowAction("drag");
  };

  const handleDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button, .tbdetails")) return;
    void runWindowAction("maximize");
  };

  return (
    <header
      className="titlebar"
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      inert={inert}
    >
      <div className="mark" aria-hidden="true">
        <Icon name="film" size={14} strokeWidth={2.2} />
      </div>
      <span className="appname">enKode</span>
      <span className="appsub" id="window-context" title={context}>
        {context}
      </span>
      <div className="tbspace" />
      <div className="tbstatus">
        <Tooltip label={tools.summary}>
          <TitlebarChip
            ref={toolsRef}
            details
            news={toolUpdates.length > 0}
            tone={tools.tone}
            aria-label={`Tools: ${tools.summary}`}
            aria-haspopup="dialog"
            aria-expanded={detail !== null}
            aria-controls={detail ? `topbar-details-${detail}` : undefined}
            onClick={() => setDetail((current) => (current ? null : tools.open))}
          >
            {tools.label}
          </TitlebarChip>
        </Tooltip>
        {detail ? (
          <TopbarDetails
            id={detail}
            panelRef={panelRef}
            onClose={closeDetail}
            onSwitch={setDetail}
            engine={engine}
            engineLoading={engineLoading}
            engineCheckedAt={lastCheckedAt}
            onReloadEngine={onReloadEngine}
            x265={x265}
            updates={toolUpdates}
            settings={settings}
            onOpenSettingsTab={(tab) => {
              setDetail(null);
              onOpenSettingsTab?.(tab);
            }}
          />
        ) : null}
      </div>
      <span className="tbsep" aria-hidden="true" />
      {onVsView ? (
        <Tooltip label="Open video.vpy in VSView">
          <TitlebarChip icon="external" onClick={onVsView}>VSView</TitlebarChip>
        </Tooltip>
      ) : (
        <span className="tbchip tbmuted" title="VSView is available in the desktop app with configured paths.">VSView</span>
      )}
      {onTracker ? (
        <Tooltip label={trackerOpen ? "Close tracker" : "Open the local release tracker"}>
          <TitlebarChip
            noDot
            active={trackerOpen}
            aria-pressed={trackerOpen}
            onClick={onTracker}
          >
            Tracker
          </TitlebarChip>
        </Tooltip>
      ) : null}
      {onBatch ? (
        <Tooltip label="CRFs, tests and encodes of several films (Ctrl+B)">
          <TitlebarChip noDot active={batchOpen} aria-pressed={batchOpen} onClick={onBatch}>
            Batch
          </TitlebarChip>
        </Tooltip>
      ) : null}
      {onQueue ? (
        <Tooltip label={queueModel.summary}>
          <TitlebarChip
            noDot
            active={queueOpen}
            count={queueCount}
            alert={queueFailed > 0}
            aria-label={queueModel.summary}
            aria-pressed={queueOpen}
            onClick={onQueue}
          >
            Queue
          </TitlebarChip>
        </Tooltip>
      ) : null}
      {onJobs ? (
        <Tooltip label={jobsRunning ? "Job history — a job is running" : "Job history"}>
          <TitlebarChip
            noDot
            active={jobsOpen}
            aria-pressed={jobsOpen}
            onClick={onJobs}
          >
            Jobs
          </TitlebarChip>
        </Tooltip>
      ) : null}
      {onCommands ? (
        <Tooltip label="Command palette (Ctrl+Shift+P)">
          <TitlebarChip
            icon="command"
            aria-haspopup="dialog"
            onClick={onCommands}
          >
            Commands
          </TitlebarChip>
        </Tooltip>
      ) : null}
      <Tooltip label="Settings">
        <button className="tbicon" type="button" aria-label="Settings" onClick={onSettings}>
          <Icon name="settings" size={16} />
        </button>
      </Tooltip>
      <div className="wc">
        <Tooltip label="Minimize" className="wc-tip">
          <button
            type="button"
            aria-label="Minimize"
            onClick={() => void runWindowAction("minimize")}
          >
            <Icon name="minimize" size={11} strokeWidth={1.2} />
          </button>
        </Tooltip>
        <Tooltip label="Maximize" className="wc-tip">
          <button
            type="button"
            aria-label="Maximize"
            onClick={() => void runWindowAction("maximize")}
          >
            <Icon name="maximize" size={11} strokeWidth={1.2} />
          </button>
        </Tooltip>
        <Tooltip label="Close" className="wc-tip">
          <button
            type="button"
            className="close"
            aria-label="Close"
            onClick={() => void runWindowAction("close")}
          >
            <Icon name="close" size={12} strokeWidth={1.3} />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}

import { useEffect, useState } from "react";
import {
  currentLabel,
  type DependencyStatus,
  hasVersionNumber,
  latestLabel,
  partOk,
  type UpdateState,
} from "../../lib/dependencyUpdates";
import { openExternal } from "../../lib/openExternal";
import type { ToolPathOverrides } from "../../lib/toolPaths";
import { Button } from "../Button";

/** What happens, or happened, to a tool on this page. */
export interface ToolWork {
  tone: "busy" | "ok" | "error";
  text: string;
}

interface DependencyCardProps {
  status: DependencyStatus;
  overrides: ToolPathOverrides;
  onOverrideChange: (key: string, value: string) => void;
  trackedVersion?: string;
  state?: UpdateState;
  /** The version the user does not want. */
  skipped?: string;
  work?: ToolWork;
  /** The version Undo brings back. */
  previous?: string;
  locked: boolean;
  lockedReason?: string;
  onUpdate: () => void;
  onUndo: () => void;
}

export function DependencyCard({
  status,
  overrides,
  onOverrideChange,
  trackedVersion,
  state: updateState,
  skipped,
  work,
  previous,
  locked,
  lockedReason,
  onUpdate,
  onUndo,
}: DependencyCardProps) {
  const { def } = status;
  const [open, setOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState(def.override?.value ?? "");
  const overrideValue = def.override ? (overrides[def.override.key]?.trim() ?? "") : "";

  useEffect(() => {
    setPathDraft(def.override?.value ?? "");
  }, [def.id, def.override?.value]);

  const versionLabel = status.ok
    ? hasVersionNumber(status.version)
      ? status.version
      : trackedVersion
        ? `${status.version} (${trackedVersion})`
        : status.version
    : "missing";

  const commitPath = () => {
    if (!def.override) return;
    const trimmed = pathDraft.trim();
    const next = !trimmed || trimmed === def.override.defaultValue ? "" : trimmed;
    if (next !== overrideValue) onOverrideChange(def.override.key, next);
  };

  const resetPath = () => {
    if (!def.override) return;
    setPathDraft(def.override.defaultValue);
    if (overrideValue) onOverrideChange(def.override.key, "");
  };

  const updateStatus = (() => {
    if (!updateState) return null;
    switch (updateState.status) {
      case "checking":
        return { tone: "muted", text: "Checking latest version…" };
      case "current":
        return { tone: "ok", text: `Up to date (latest ${latestLabel(def, updateState.latest)}).` };
      case "available":
        return {
          tone: skipped === updateState.latest ? "muted" : "update",
          text: `${skipped === updateState.latest ? "Skipped" : "Update available"}: ${currentLabel(def, status, updateState.current)} → ${latestLabel(def, updateState.latest)}`,
        };
      case "untracked":
        return {
          tone: "muted",
          text: `Latest ${latestLabel(def, updateState.latest)} — installed version not tracked.`,
        };
      case "manual":
        return { tone: "muted", text: updateState.text };
      case "error":
        return { tone: "error", text: `Update check failed: ${updateState.message}` };
    }
  })();

  return (
    <article className={`depcard${status.ok ? "" : " missing"}${def.required ? "" : " optional"}`}>
      <div className="deprowhead">
        <span className={`depdot${status.ok ? " ok" : " bad"}`} aria-hidden="true" />
        <div className="deptitle">
          <b>{def.name}</b>
          <span className="depversion">{versionLabel}</span>
        </div>
        <div className="depactions">
          {def.link ? (
            <Button
              size="sm"
              variant="ghost"
              title={def.link}
              onClick={() => void openExternal(def.link ?? "")}
            >
              {def.linkLabel ?? "Open"}
            </Button>
          ) : null}
          {previous ? (
            <Button size="sm" variant="ghost" disabled={locked} title={lockedReason ?? `Go back to ${previous}`} onClick={onUndo}>
              Undo
            </Button>
          ) : null}
          {def.update && (!status.ok || updateState?.status === "available" || updateState?.status === "untracked") ? (
            <Button size="sm" variant={status.ok ? "ghost" : "primary"} disabled={locked} title={lockedReason} onClick={onUpdate}>
              {status.ok ? "Update" : "Install"}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? "Hide" : "Path"}
          </Button>
        </div>
      </div>
      {updateStatus ? (
        <div className={`depupdatestate ${updateStatus.tone}`}>{updateStatus.text}</div>
      ) : null}
      {work ? <div className={`depnotice ${work.tone === "busy" ? "info" : work.tone}`}>{work.text}</div> : null}
      {open ? (
        <div className="depdetails">
          <div className="deppurpose">{def.purpose}</div>
          <div className="deppaths">
            {def.parts.map((expected, index) => {
              const result = status.results[index];
              const ok = partOk(result, expected.kind);
              return (
                <div className={`deppathline${ok ? "" : " off"}`} key={`${expected.path}-${index}`}>
                  <span>
                    {expected.kind === "dir" ? "dir" : expected.optional ? "file (optional)" : "file"}
                  </span>
                  <code title={expected.path}>{expected.path}</code>
                </div>
              );
            })}
          </div>
          {def.override ? (
            <div className="depoverride">
              <label htmlFor={`dep-override-${def.id}`}>{def.override.label}</label>
              <div className="depoverride-row">
                <input
                  id={`dep-override-${def.id}`}
                  className="inp"
                  value={pathDraft}
                  placeholder={def.override.defaultValue}
                  spellCheck={false}
                  onChange={(event) => setPathDraft(event.target.value)}
                  onBlur={commitPath}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      commitPath();
                      event.currentTarget.blur();
                    } else if (event.key === "Escape") {
                      setPathDraft(def.override?.value ?? "");
                      event.currentTarget.blur();
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!overrideValue && pathDraft.trim() === def.override.defaultValue}
                  onClick={resetPath}
                >
                  Default
                </Button>
              </div>
              <div className="depnote">
                {overrideValue ? "Override active. " : ""}
                Default: <code>{def.override.defaultValue}</code>
              </div>
            </div>
          ) : (
            <div className="depnote">This path follows Settings → Paths &amp; engine.</div>
          )}
          <div className="depnote">{def.required ? "Required." : "Optional."}</div>
        </div>
      ) : null}
    </article>
  );
}

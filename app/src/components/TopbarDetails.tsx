import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import type { BridgeSettings } from "../lib/settings";
import type { EngineStatus } from "../lib/engine";
import { probeTools, type ToolProbeResult } from "../lib/bridge";
import {
  dependencyDefinitions,
  type DependencyDefinition,
} from "../lib/dependencies";
import { detectBrowserPlatform } from "../lib/platform";
import { loadToolPathOverrides } from "../lib/toolPaths";
import type { ToolUpdate } from "../lib/toolUpdates";
import { openExternal } from "../lib/openExternal";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Pill } from "./Pill";
import { Segmented } from "./Segmented";

export interface X265Probe {
  status: "idle" | "checking" | "ok" | "missing" | "error";
  definition: DependencyDefinition | null;
  path: string;
  version: string;
  error: string | null;
  result: ToolProbeResult | null;
  refresh: () => Promise<void>;
}

export function useX265Probe(
  settings: BridgeSettings | undefined,
  enabled: boolean,
): X265Probe {
  const definition = useMemo(
    () =>
      settings
        ? dependencyDefinitions(settings, loadToolPathOverrides(), detectBrowserPlatform()).find((item) => item.id === "x265") ?? null
        : null,
    [settings],
  );
  const [state, setState] = useState<{
    status: X265Probe["status"];
    version: string;
    error: string | null;
    result: ToolProbeResult | null;
  }>({ status: "idle", version: "", error: null, result: null });
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(async () => {
    setAttempt((value) => value + 1);
  }, []);
  useEffect(() => {
    if (!enabled || !definition) {
      setState({ status: "idle", version: "", error: null, result: null });
      return;
    }
    let cancelled = false;
    setState((current) => ({ ...current, status: "checking", error: null }));
    void (async () => {
      try {
        const results = await probeTools(
          definition.parts.map((part, index) => ({
            id: `x265-detail:${index}`,
            path: part.path,
            args: part.args,
          })),
        );
        if (cancelled) return;
        const result = results[0] ?? null;
        const ok = Boolean(
          result && (definition.parts[0]?.kind === "dir" ? result.isDir : result.isFile),
        );
        const text = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`;
        setState({
          status: ok ? "ok" : "missing",
          version: ok ? definition.version([text, ...results.slice(1).map((item) => `${item.stdout}\n${item.stderr}`)]) : "",
          error: null,
          result,
        });
      } catch (caught) {
        if (!cancelled) {
          setState({
            status: "error",
            version: "",
            error: caught instanceof Error ? caught.message : String(caught),
            result: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [definition, enabled, attempt]);

  return {
    ...state,
    definition,
    path: definition?.parts[0]?.path ?? "",
    refresh,
  };
}

interface TopbarDetailsProps {
  id: "engine" | "x265";
  panelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onSwitch: (id: "engine" | "x265") => void;
  engine: EngineStatus | undefined;
  engineLoading: boolean;
  engineCheckedAt: number | null;
  onReloadEngine?: () => void;
  x265: X265Probe;
  updates: ToolUpdate[];
  settings?: BridgeSettings;
  onOpenSettingsTab?: (tab: "paths" | "dependencies" | "about") => void;
}

function formatChecked(at: number | null): string {
  if (!at) return "This session";
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function TopbarDetails({
  id,
  panelRef,
  onClose,
  onSwitch,
  engine,
  engineLoading,
  engineCheckedAt,
  onReloadEngine,
  x265,
  updates,
  settings,
  onOpenSettingsTab,
}: TopbarDetailsProps) {
  const isEngine = id === "engine";
  const info = engine?.info ?? null;
  const engineReady = Boolean(engine?.ready);
  const features = info?.features ?? [];
  const x265Tone = x265.status === "ok" ? "ok" : x265.status === "missing" || x265.status === "error" ? "bad" : "neutral";
  const x265Label = x265.status === "checking" || x265.status === "idle"
    ? "Checking…"
    : x265.status === "ok"
      ? "Ready"
      : x265.status === "missing"
        ? "Not found"
        : "Check failed";

  return (
    <div
      className="tbdetails"
      id={`topbar-details-${id}`}
      role="dialog"
      aria-modal="false"
      aria-label={isEngine ? "Engine details" : "x265 encoder details"}
      ref={panelRef}
      tabIndex={-1}
    >
      <div className="tbdetails-head">
        <div>
          <Segmented
            label="Tool"
            options={[
              { value: "engine", label: "Engine" },
              { value: "x265", label: "x265" },
            ]}
            value={id}
            onChange={onSwitch}
          />
        </div>
        <Pill tone={isEngine ? (engineReady ? "ok" : "run") : x265Tone === "ok" ? "ok" : x265Tone === "bad" ? "bad" : "neutral"}>
          {isEngine ? (engineLoading ? "Checking" : engineReady ? "Ready" : "Needs attention") : x265Label}
        </Pill>
        <button className="tbdetails-close" type="button" aria-label="Close details" onClick={onClose}>
          <Icon name="close" size={13} />
        </button>
      </div>
      {updates.length ? (
        <div className="tbdetails-updates">
          <span>
            <b>{updates.length === 1 ? "1 tool update" : `${updates.length} tool updates`}</b>
            {updates.map((update) => `${update.name} ${update.latest}`).join(", ")}
          </span>
          <Button size="sm" variant="primary" onClick={() => onOpenSettingsTab?.("dependencies")}>
            Show
          </Button>
        </div>
      ) : null}
      {isEngine ? (
        <>
          <div className="tbdetails-path mono" title={info?.path || settings?.filmPy || undefined}>
            {info?.path || settings?.filmPy || "No film.py path configured"}
          </div>
          <dl className="tbdetails-grid">
            <div><dt>Version</dt><dd className="mono">{info?.commit || "Unknown"}</dd></div>
            <div><dt>Health</dt><dd>{engineReady ? "Required features available" : `${engine?.issues.length ?? 0} issue${engine?.issues.length === 1 ? "" : "s"}`}</dd></div>
            <div><dt>Last check</dt><dd>{engineLoading ? "Checking now…" : formatChecked(engineCheckedAt)}</dd></div>
            <div><dt>Features</dt><dd>{features.length ? `${features.length} reported` : "None reported"}</dd></div>
          </dl>
          {engine?.issues.length ? (
            <ul className="tbdetails-issues">
              {engine.issues.slice(0, 5).map((issue) => <li key={issue}>{issue}</li>)}
              {engine.issues.length > 5 ? <li>+{engine.issues.length - 5} more</li> : null}
            </ul>
          ) : null}
          {features.length ? (
            <details className="tbdetails-more">
              <summary>Engine features</summary>
              <div className="tbdetails-features">
                {features.map((feature) => <code key={feature}>{feature}</code>)}
              </div>
            </details>
          ) : null}
          <div className="tbdetails-actions">
            <Button size="sm" disabled={!onReloadEngine || engineLoading} title={engineLoading ? "Engine check is already running." : "Check the engine again."} onClick={onReloadEngine}>
              {engineLoading ? "Checking…" : "Check again"}
            </Button>
            <button type="button" className="linkbtn" onClick={() => onOpenSettingsTab?.("about")}>About</button>
            <button type="button" className="linkbtn" onClick={() => onOpenSettingsTab?.("dependencies")}>Dependencies</button>
          </div>
        </>
      ) : (
        <>
          <div className="tbdetails-path mono" title={x265.path || undefined}>
            {x265.path || "No x265 executable configured"}
          </div>
          <dl className="tbdetails-grid">
            <div><dt>Version</dt><dd className="mono">{x265.version || (x265.status === "missing" ? "Not detected" : "—")}</dd></div>
            <div><dt>Status</dt><dd>{x265Label}</dd></div>
            <div className="wide"><dt>Purpose</dt><dd>{x265.definition?.purpose || "HEVC encoding and Dolby Vision P7 FEL baking."}</dd></div>
          </dl>
          {x265.status === "missing" ? (
            <div className="tbdetails-note">The encoder was not found at this path. Choose or install it in Settings → Dependencies.</div>
          ) : null}
          {x265.error ? <div className="tbdetails-note bad">{x265.error}</div> : null}
          {x265.result && x265.status === "missing" && (x265.result.stderr || x265.result.stdout) ? (
            <details className="tbdetails-more">
              <summary>Probe output</summary>
              <pre className="tbdetails-output">{(x265.result.stderr || x265.result.stdout).trim().slice(0, 1200)}</pre>
            </details>
          ) : null}
          <div className="tbdetails-actions">
            <Button size="sm" disabled={!x265.definition || x265.status === "checking"} title={x265.status === "checking" ? "Encoder check is already running." : "Check the encoder again."} onClick={() => void x265.refresh()}>
              {x265.status === "checking" ? "Checking…" : "Check again"}
            </Button>
            {x265.definition?.link ? (
              <button type="button" className="linkbtn" onClick={() => void openExternal(x265.definition!.link!)}>
                Project &amp; releases
              </button>
            ) : null}
            <button type="button" className="linkbtn" onClick={() => onOpenSettingsTab?.("dependencies")}>Dependencies</button>
          </div>
        </>
      )}
    </div>
  );
}

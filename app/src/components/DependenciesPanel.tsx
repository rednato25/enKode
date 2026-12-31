import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dependencyDefinitions, dependencyGroups } from "../lib/dependencies";
import type { DependencyStatus, UpdateState } from "../lib/dependencyUpdates";
import { errorText } from "../lib/errors";
import { openExternal } from "../lib/openExternal";
import { getPlatformCapabilities, type RuntimePlatform } from "../lib/platform";
import type { BridgeSettings } from "../lib/settings";
import { loadToolVersions, saveToolVersions, type ToolPathOverrides, type ToolVersionMap } from "../lib/toolPaths";
import {
  checkTool,
  checkTools,
  installUpdate,
  inUpdateOrder,
  pendingUpdates,
  probeDependencies,
  RolledBack,
  undoUpdate,
  withToolsLocked,
} from "../lib/toolUpdates";
import { storedToolUpdates, storeToolUpdates, useStoredToolUpdates } from "../lib/useToolUpdates";
import { Button } from "./Button";
import { Pill } from "./Pill";
import { DependencyCard, type ToolWork } from "./settings/DependencyCard";

interface DependenciesPanelProps {
  settings: BridgeSettings;
  overrides: ToolPathOverrides;
  platform: RuntimePlatform;
  /** Why tools cannot be replaced now, for example a running encode. */
  lockedReason?: string;
  /** The engine has `film tool-check`. */
  canTest?: boolean;
  onOverrideChange: (key: string, value: string) => void;
  syncError?: string | null;
  onSyncToolPaths?: () => Promise<void>;
}

export function DependenciesPanel({
  settings,
  overrides,
  platform,
  lockedReason,
  canTest = false,
  onOverrideChange,
  syncError,
  onSyncToolPaths,
}: DependenciesPanelProps) {
  const automatic = getPlatformCapabilities(platform).automaticToolUpdates;
  const defs = useMemo(() => dependencyDefinitions(settings, overrides, platform), [settings, overrides, platform]);
  const [statuses, setStatuses] = useState<DependencyStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, UpdateState>>({});
  const [checking, setChecking] = useState(false);
  const [work, setWork] = useState<Record<string, ToolWork>>({});
  const [updating, setUpdating] = useState(false);
  const { skipped, previous } = useStoredToolUpdates();
  const tracked = useRef<ToolVersionMap>(loadToolVersions());
  const checkSeq = useRef(0);

  const refresh = useCallback(
    async (force = false) => {
      const seq = ++checkSeq.current;
      setLoading(true);
      setError(null);
      try {
        const found = await probeDependencies(defs);
        if (seq !== checkSeq.current) return;
        setStatuses(found);
        setLoading(false);
        if (!automatic) return;
        setChecking(true);
        const next = await checkTools(found, tracked.current, force);
        if (seq === checkSeq.current) setStates(next);
      } catch (caught) {
        if (seq === checkSeq.current) setError(errorText(caught));
      } finally {
        if (seq === checkSeq.current) {
          setLoading(false);
          setChecking(false);
        }
      }
    },
    [automatic, defs],
  );
  useEffect(() => void refresh(), [refresh]);

  const pending = useMemo(() => pendingUpdates(statuses, states, skipped), [skipped, states, statuses]);
  // The dot in the title bar follows what this page knows.
  const answered = Object.values(states).some((state) => state.status === "current" || state.status === "available");
  useEffect(() => {
    if (answered) storeToolUpdates({ checkedAt: Date.now(), updates: pending });
  }, [answered, pending]);

  const report = (id: string, tone: ToolWork["tone"], text: string) =>
    setWork((all) => ({ ...all, [id]: { tone, text } }));
  const track = (id: string, version: string) => {
    tracked.current = { ...tracked.current, [id]: version };
    saveToolVersions(tracked.current);
  };
  const doNotOffer = (id: string, version: string) =>
    storeToolUpdates({ skipped: { ...storedToolUpdates().skipped, [id]: version } });
  /** What Undo would bring back; null forgets it. */
  const remember = (id: string, old: (typeof previous)[string] | null) => {
    const { [id]: _old, ...others } = storedToolUpdates().previous;
    storeToolUpdates({ previous: old ? { ...others, [id]: old } : others });
  };
  /** Read one tool again after it changed. */
  const reread = async (id: string) => {
    const [status] = await probeDependencies(defs.filter((def) => def.id === id));
    if (!status) return;
    const state = await checkTool(status, tracked.current[id]);
    setStatuses((all) => all.map((item) => (item.def.id === id ? status : item)));
    setStates((all) => ({ ...all, [id]: state }));
  };

  const updateOne = async (id: string) => {
    const status = statuses.find((item) => item.def.id === id);
    if (!status) return;
    try {
      const done = await installUpdate(status, tracked.current[id], {
        settings,
        canTest,
        syncPaths: onSyncToolPaths,
        onStep: (text) => report(id, "busy", text),
      });
      track(id, done.version);
      remember(id, done.previous);
      await reread(id);
      report(id, "ok", `${done.version} is installed${done.tested ? " and passed its test" : " and starts; it has no test of its own"}.`);
    } catch (caught) {
      if (caught instanceof RolledBack) doNotOffer(id, caught.version);
      await reread(id).catch(() => undefined);
      report(id, "error", errorText(caught));
    }
  };
  const update = async (ids: string[]) => {
    if (updating || lockedReason) return;
    setUpdating(true);
    // deew stops with an older truehdd, so it never goes alone.
    const withTruehdd = ids.includes("deew") && pending.some((item) => item.id === "truehdd");
    const wanted = [...new Set(withTruehdd ? [...ids, "truehdd"] : ids)];
    try {
      await withToolsLocked(settings, async () => {
        for (const { id } of inUpdateOrder(wanted.map((id) => ({ id })))) await updateOne(id);
      });
    } catch (caught) {
      for (const id of ids) report(id, "error", errorText(caught));
    } finally {
      setUpdating(false);
    }
  };
  const undo = async (id: string) => {
    const def = defs.find((item) => item.id === id);
    const old = previous[id];
    if (!def || !old || updating || lockedReason) return;
    setUpdating(true);
    report(id, "busy", "Putting the old version back…");
    try {
      await withToolsLocked(settings, () => undoUpdate(def, old, settings));
      const state = states[id];
      if (state && "latest" in state) doNotOffer(id, state.latest);
      remember(id, null);
      track(id, old.version);
      await reread(id);
      report(id, "ok", `${old.version} is back.`);
    } catch (caught) {
      report(id, "error", errorText(caught));
    } finally {
      setUpdating(false);
    }
  };
  const skip = (id: string) => {
    const state = states[id];
    if (state?.status === "available") doNotOffer(id, state.latest);
  };

  const okCount = statuses.filter((status) => status.ok).length;
  const missingCount = statuses.length - okCount;
  const requiredMissing = statuses.filter((status) => status.def.required && !status.ok).length;
  const groups = dependencyGroups(platform)
    .map((group) => ({ ...group, items: statuses.filter((status) => status.def.group === group.id) }))
    .filter((group) => group.items.length > 0);
  const installable = pending.filter((item) => !item.manual);
  const locked = Boolean(lockedReason) || updating;

  return (
    <section className="settings-section depspanel">
      <div className="depshead">
        <div>
          <h3>Dependencies</h3>
          <div className="note">
            {automatic
              ? "enKode looks for newer versions twice a day. Every update is tested, and the old version comes back when it fails."
              : "Automatic tool installation is Windows-only for now. Install tools with your package manager or Python environment, then set their paths or overrides below."}
          </div>
        </div>
        <Button size="sm" variant="ghost" disabled={loading || checking || updating} onClick={() => void refresh(true)}>
          {loading || checking ? "Checking…" : "Check again"}
        </Button>
      </div>
      {syncError ? <div className="tagsearcherror">{syncError}</div> : null}
      {pending.length ? (
        <section className="depupdates" aria-label="Updates">
          <div className="depupdateshead">
            <b>
              {pending.length} update{pending.length === 1 ? "" : "s"}
            </b>
            {lockedReason ? <span className="note">{lockedReason}</span> : null}
            {installable.length > 1 ? (
              <Button
                size="sm"
                variant="primary"
                disabled={locked}
                title={lockedReason}
                onClick={() => void update(installable.map((item) => item.id))}
              >
                Update all
              </Button>
            ) : null}
          </div>
          <ul>
            {pending.map((item) => (
              <li key={item.id}>
                <b>{item.name}</b>
                <span className="mono">
                  {item.current} → {item.latest}
                </span>
                {item.untested ? (
                  <span className="note" title="No film was made with this version of the tool by the author of enKode. It is tested after the update, and Undo brings the old one back.">
                    not tried on a film yet
                  </span>
                ) : null}
                <span className="depupdatework" data-tone={work[item.id]?.tone} role="status">
                  {work[item.id]?.text}
                </span>
                <Button size="sm" variant="ghost" disabled={updating} title="Do not offer this version again" onClick={() => skip(item.id)}>
                  Skip
                </Button>
                {item.manual ? (
                  <Button size="sm" onClick={() => void openExternal(defs.find((def) => def.id === item.id)?.link ?? "")}>
                    Download
                  </Button>
                ) : (
                  <Button size="sm" disabled={locked} title={lockedReason} onClick={() => void update([item.id])}>
                    Update
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="depssummary">
        <Pill tone={missingCount === 0 ? "ok" : requiredMissing ? "bad" : "run"}>
          {okCount} OK / {missingCount} missing
        </Pill>
        <span className="note">
          {requiredMissing
            ? `${requiredMissing} required tool${requiredMissing === 1 ? "" : "s"} missing.`
            : "All required tools detected."}
        </span>
      </div>
      {error ? <div className="tagsearcherror">{error}</div> : null}
      {loading && !statuses.length ? <div className="note">Checking dependencies…</div> : null}
      {groups.map((group) => (
        <section className="depgroup" key={group.id}>
          <div className="depgrouphead">
            <h4>{group.label}</h4>
            <span className="note">{group.note}</span>
          </div>
          <div className="depgrid">
            {group.items.map((status) => {
              const { id } = status.def;
              return (
                <DependencyCard
                  key={id}
                  status={status}
                  overrides={overrides}
                  onOverrideChange={onOverrideChange}
                  trackedVersion={tracked.current[id]}
                  state={states[id] ?? (checking ? { status: "checking" } : undefined)}
                  skipped={skipped[id]}
                  work={work[id]}
                  previous={previous[id]?.version}
                  locked={locked}
                  lockedReason={lockedReason}
                  onUpdate={() => void update([id])}
                  onUndo={() => void undo(id)}
                />
              );
            })}
          </div>
        </section>
      ))}
      <div className="depnote depfootnote">
        Path overrides are written to <code>tool_paths.json</code> next to <code>film.py</code> when you save. DEE is a
        private Dolby copy and is never downloaded.
      </div>
    </section>
  );
}

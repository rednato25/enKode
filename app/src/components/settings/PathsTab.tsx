import { ENGINE_LEGACY_WARNING, type EngineStatus } from "../../lib/engine";
import { PATH_FIELDS } from "../../lib/pathCheck";
import { platformLabel, type RuntimePlatform } from "../../lib/platform";
import type { BridgeSettings } from "../../lib/settings";
import { Button } from "../Button";
import { Field } from "../Field";
import { Pill } from "../Pill";
import { usePathCheck } from "./usePathCheck";

interface PathsTabProps {
  draft: BridgeSettings;
  onChange: (patch: Partial<BridgeSettings>) => void;
  engine: EngineStatus;
  engineBusy: boolean;
  /** The paths differ from the saved ones, which the engine check uses. */
  pathsDirty: boolean;
  platform: RuntimePlatform;
  onReloadEngine?: () => void;
  onTestNotification?: () => void;
  onOpenStorage?: () => void;
}

export function PathsTab({
  draft,
  onChange,
  engine,
  engineBusy,
  pathsDirty,
  platform,
  onReloadEngine,
  onTestNotification,
  onOpenStorage,
}: PathsTabProps) {
  const problems = usePathCheck(draft);
  const { info } = engine;
  return (
    <>
      <div className="settings-paths">
        {PATH_FIELDS.map(({ key, label }) => {
          const id = `settings-${key}`;
          const problem = problems[key];
          return (
            <Field key={key} label={label} htmlFor={id}>
              <input
                id={id}
                className="inp"
                value={draft[key]}
                aria-invalid={Boolean(problem)}
                aria-describedby={problem ? `${id}-problem` : undefined}
                onChange={(event) => onChange({ [key]: event.target.value })}
                spellCheck={false}
              />
              {problem ? (
                <div className="field-problem" id={`${id}-problem`} role="alert">
                  {problem}
                </div>
              ) : null}
            </Field>
          );
        })}
      </div>

      <section className="settings-section">
        <h3>Engine</h3>
        <div className="engineinfo-row">
          <span>Status</span>
          <span>
            <Pill tone={engine.ready ? "ok" : "bad"}>{engine.ready ? "Ready" : "Not ready"}</Pill>
          </span>
        </div>
        <div className="engineinfo-row">
          <span>Version</span>
          <code title={info?.features?.length ? `Features: ${info.features.join(", ")}` : undefined}>
            {info?.commit || "unknown"}
          </code>
        </div>
        {!engine.ready && engine.issues.length ? (
          <div className="engine-warning">
            {ENGINE_LEGACY_WARNING} {engine.issues.join(". ")}
          </div>
        ) : null}
        {onReloadEngine ? (
          <div className="settings-inline">
            <Button
              variant="ghost"
              disabled={engineBusy || pathsDirty}
              title={pathsDirty ? "Save the paths first." : undefined}
              onClick={onReloadEngine}
            >
              {engineBusy ? "Checking…" : "Check the engine again"}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="settings-section">
        <h3>Notifications</h3>
        <div className="settings-inline">
          <label className="check">
            <input
              type="checkbox"
              checked={draft.notifications}
              onChange={(event) => onChange({ notifications: event.target.checked })}
            />
            {platform === "windows" ? "Windows" : platformLabel(platform)} notification when a job finishes or fails
          </label>
          {onTestNotification ? (
            <Button variant="ghost" size="sm" disabled={!draft.notifications} onClick={onTestNotification}>
              Send a test
            </Button>
          ) : null}
        </div>
      </section>

      {onOpenStorage ? (
        <section className="settings-section">
          <h3>Storage</h3>
          <div className="settings-inline">
            <Button variant="ghost" onClick={onOpenStorage}>
              Show disk space per film…
            </Button>
          </div>
        </section>
      ) : null}
    </>
  );
}

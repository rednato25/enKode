import { useEffect, useState, type KeyboardEvent } from "react";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DependenciesPanel } from "../components/DependenciesPanel";
import { Icon } from "../components/Icon";
import { Modal } from "../components/Modal";
import { AboutTab } from "../components/settings/AboutTab";
import { ApiKeysTab } from "../components/settings/ApiKeysTab";
import { AudioDefaultsTab } from "../components/settings/AudioDefaultsTab";
import { EncoderDefaultsTab } from "../components/settings/EncoderDefaultsTab";
import { PathsTab } from "../components/settings/PathsTab";
import {
  formFromAudioDefaults,
  sameAudioDefaults,
  valuesFromAudioDefaultsForm,
  type AudioDefaultsForm,
  type AudioDefaultsPayload,
} from "../lib/audioDefaults";
import { IS_DESKTOP, writeToolPaths } from "../lib/bridge";
import { loadAudioDefaults, saveAudioDefaults, type EngineStatus } from "../lib/engine";
import {
  encoderForm,
  loadEncoderDefaults,
  sameForm,
  saveEncoderDefaults,
  type EncoderDefaults,
  type EncoderDefaultsForm,
} from "../lib/encoderDefaults";
import { errorText } from "../lib/errors";
import { PATH_FIELDS } from "../lib/pathCheck";
import type { RuntimePlatform } from "../lib/platform";
import type { BridgeSettings } from "../lib/settings";
import {
  buildToolPathsPayload,
  loadToolPathOverrides,
  saveToolPathOverrides,
  type ToolPathOverrides,
} from "../lib/toolPaths";

export type SettingsTab = "paths" | "dependencies" | "apikeys" | "encoder" | "audio" | "about";

const TABS: { key: SettingsTab; label: string }[] = [
  { key: "paths", label: "Paths & engine" },
  { key: "dependencies", label: "Dependencies" },
  { key: "apikeys", label: "API keys" },
  { key: "encoder", label: "Encoder defaults" },
  { key: "audio", label: "Audio defaults" },
  { key: "about", label: "About" },
];

interface SettingsDialogProps {
  settings: BridgeSettings;
  engine: EngineStatus;
  platform: RuntimePlatform;
  engineBusy?: boolean;
  initialTab?: SettingsTab;
  updateBlockedReason?: string;
  /** Why the tools cannot be replaced now. */
  toolsLockedReason?: string;
  onReloadEngine?: () => void;
  onClose: () => void;
  onSave: (settings: BridgeSettings) => void;
  onTestNotification?: () => void;
  onOpenStorage?: () => void;
  onReport: () => void;
}

function trimmed(draft: BridgeSettings): BridgeSettings {
  return {
    workDir: draft.workDir.trim(),
    toolsDir: draft.toolsDir.trim(),
    filmPy: draft.filmPy.trim(),
    python: draft.python.trim(),
    vsview: draft.vsview.trim(),
    notifications: draft.notifications,
    tmdbApiKey: draft.tmdbApiKey.trim(),
    tvdbApiKey: draft.tvdbApiKey.trim(),
  };
}

export function SettingsDialog({
  settings,
  engine,
  platform,
  engineBusy = false,
  initialTab = "paths",
  updateBlockedReason,
  toolsLockedReason,
  onReloadEngine,
  onClose,
  onSave,
  onTestNotification,
  onOpenStorage,
  onReport,
}: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<BridgeSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  const [audio, setAudio] = useState<AudioDefaultsPayload | null>(null);
  const [audioForm, setAudioForm] = useState<AudioDefaultsForm | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  const [encoder, setEncoder] = useState<EncoderDefaults | null>(null);
  const [encoderDraft, setEncoderDraft] = useState<EncoderDefaultsForm | null>(null);
  const [encoderError, setEncoderError] = useState<string | null>(null);
  const encoderSupported = Boolean(engine.info?.features.includes("encoder_defaults"));
  const tabs = encoderSupported ? TABS : TABS.filter(({ key }) => key !== "encoder");

  const [overrides, setOverrides] = useState<ToolPathOverrides>(() => loadToolPathOverrides());
  const [savedOverrides, setSavedOverrides] = useState(overrides);
  const [toolError, setToolError] = useState<string | null>(null);

  useEffect(() => {
    if (!engine.ready) return;
    let cancelled = false;
    setAudioLoading(true);
    setAudioError(null);
    loadAudioDefaults(settings.python, settings.filmPy)
      .then((payload) => {
        if (cancelled) return;
        setAudio(payload);
        setAudioForm(formFromAudioDefaults(payload));
      })
      .catch((caught: unknown) => {
        if (!cancelled) setAudioError(errorText(caught));
      })
      .finally(() => {
        if (!cancelled) setAudioLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [engine.ready, settings.filmPy, settings.python]);

  useEffect(() => {
    if (!engine.ready || !encoderSupported) return;
    let cancelled = false;
    loadEncoderDefaults(settings.python, settings.filmPy)
      .then((data) => {
        if (cancelled) return;
        setEncoder(data);
        setEncoderDraft(encoderForm(data));
      })
      .catch((caught: unknown) => {
        if (!cancelled) setEncoderError(errorText(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [encoderSupported, engine.ready, settings.filmPy, settings.python]);

  const encoderDirty = Boolean(encoder && encoderDraft && !sameForm(encoderDraft, encoderForm(encoder)));
  const parsedAudio = audioForm ? valuesFromAudioDefaultsForm(audioForm) : null;
  const audioDirty = Boolean(audio && parsedAudio && (!parsedAudio.values || !sameAudioDefaults(parsedAudio.values, audio)));
  const next = trimmed(draft);
  const settingsDirty = (Object.keys(next) as (keyof BridgeSettings)[]).some((key) => next[key] !== settings[key]);
  const pathsDirty = PATH_FIELDS.some(({ key }) => next[key] !== settings[key]);
  const dirty = settingsDirty || audioDirty || encoderDirty || JSON.stringify(overrides) !== JSON.stringify(savedOverrides);

  const save = async () => {
    if (saving) return;
    setAudioError(null);
    setToolError(null);
    if (audioDirty && !parsedAudio?.values) {
      setTab("audio");
      setAudioError(parsedAudio?.error ?? null);
      return;
    }
    setSaving(true);
    try {
      if (audioDirty && parsedAudio?.values) {
        try {
          await saveAudioDefaults(next.python, next.filmPy, parsedAudio.values);
        } catch (caught) {
          setTab("audio");
          setAudioError(`The audio defaults were not saved: ${errorText(caught)}`);
          return;
        }
      }
      if (encoderDirty && encoderDraft) {
        setEncoderError(null);
        try {
          const data = await saveEncoderDefaults(next.python, next.filmPy, encoderDraft);
          setEncoder(data);
          setEncoderDraft(encoderForm(data));
        } catch (caught) {
          setTab("encoder");
          setEncoderError(`The encoder defaults were not saved: ${errorText(caught)}`);
          return;
        }
      }
      if (IS_DESKTOP) {
        try {
          await writeToolPaths(next.filmPy, buildToolPathsPayload(next, overrides));
        } catch (caught) {
          setTab("dependencies");
          setToolError(`The tool paths were not saved: ${errorText(caught)}`);
          return;
        }
      }
      saveToolPathOverrides(overrides);
      onSave(next);
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => (dirty ? setConfirmClose(true) : onClose());

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((item) => item.key === tab);
    const target: Record<string, number> = {
      ArrowLeft: (at + tabs.length - 1) % tabs.length,
      ArrowRight: (at + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!(event.key in target)) return;
    event.preventDefault();
    const { key } = tabs[target[event.key]];
    setTab(key);
    document.getElementById(`settings-tab-${key}`)?.focus();
  };
  const change = (patch: Partial<BridgeSettings>) => setDraft((current) => ({ ...current, ...patch }));

  return (
    <>
      <Modal labelledBy="settings-title" onClose={requestClose} className="settings">
        <div className="mhead">
          <h2 id="settings-title">Settings</h2>
          <button className="x" type="button" aria-label="Close" onClick={requestClose}>
            <Icon name="close" size={15} strokeWidth={2} />
          </button>
        </div>
        <div className="mbody">
          <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKeyDown}>
            {tabs.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`settings-tab-${key}`}
                aria-controls="settings-panel"
                aria-selected={tab === key}
                tabIndex={tab === key ? 0 : -1}
                className={tab === key ? "settings-tab active" : "settings-tab"}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div id="settings-panel" className="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
            {tab === "paths" ? (
              <PathsTab
                draft={draft}
                onChange={change}
                engine={engine}
                engineBusy={engineBusy}
                pathsDirty={pathsDirty}
                platform={platform}
                onReloadEngine={onReloadEngine}
                onTestNotification={onTestNotification}
                onOpenStorage={onOpenStorage && !dirty ? onOpenStorage : undefined}
              />
            ) : null}
            {tab === "dependencies" ? (
              <DependenciesPanel
                settings={draft}
                overrides={overrides}
                platform={platform}
                lockedReason={toolsLockedReason}
                canTest={Boolean(engine.info?.features.includes("tool_check"))}
                syncError={toolError}
                onOverrideChange={(key, value) => {
                  setToolError(null);
                  setOverrides((current) => {
                    const { [key]: _old, ...rest } = current;
                    return value.trim() ? { ...rest, [key]: value.trim() } : rest;
                  });
                }}
                onSyncToolPaths={async () => {
                  await writeToolPaths(next.filmPy, buildToolPathsPayload(next, overrides));
                  saveToolPathOverrides(overrides);
                  setSavedOverrides(overrides);
                  setToolError(null);
                }}
              />
            ) : null}
            {tab === "apikeys" ? <ApiKeysTab draft={draft} onChange={change} /> : null}
            {tab === "encoder" ? (
              <EncoderDefaultsTab data={encoder} form={encoderDraft} error={encoderError} disabled={saving} onChange={setEncoderDraft} />
            ) : null}
            {tab === "audio" ? (
              <AudioDefaultsTab
                form={audioForm}
                engineReady={engine.ready}
                loading={audioLoading}
                error={audioError}
                path={audio?.path ?? null}
                disabled={saving}
                onChange={(key, value) => setAudioForm((current) => (current ? { ...current, [key]: value } : current))}
              />
            ) : null}
            {tab === "about" ? (
              <AboutTab onReport={onReport} engineCommit={engine.info?.commit} platform={platform} blockedReason={updateBlockedReason} />
            ) : null}
          </div>

          <div className="mfoot">
            <div className="spacer" />
            <Button variant="ghost" onClick={requestClose}>
              {dirty ? "Cancel" : "Close"}
            </Button>
            <Button variant="primary" disabled={saving || !dirty} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      </Modal>
      {confirmClose ? (
        <ConfirmDialog
          title="Discard the changes?"
          description="The settings you changed are not saved."
          confirmLabel="Discard"
          danger
          onConfirm={onClose}
          onClose={() => setConfirmClose(false)}
        />
      ) : null}
    </>
  );
}

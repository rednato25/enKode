import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { REPOSITORY_URL } from "../../lib/appInfo";
import {
  checkAppUpdate,
  downloadAppUpdate,
  installAppUpdate,
  IS_DESKTOP,
  type AppUpdateInfo,
} from "../../lib/bridge";
import { errorText } from "../../lib/errors";
import { openExternal } from "../../lib/openExternal";
import {
  automaticUpdateUnavailableReason,
  getPlatformCapabilities,
  platformLabel,
  type RuntimePlatform,
} from "../../lib/platform";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { Pill } from "../Pill";

interface AboutTabProps {
  onReport: () => void;
  engineCommit: string | undefined;
  platform: RuntimePlatform;
  /** Why an update cannot be installed now. */
  blockedReason?: string;
}

type UpdateCheck =
  | { status: "checking" }
  | { status: "ready"; info: AppUpdateInfo }
  | { status: "error"; message: string };

export function AboutTab({ onReport, engineCommit, platform, blockedReason }: AboutTabProps) {
  const [version, setVersion] = useState("");
  const [check, setCheck] = useState<UpdateCheck>({ status: "checking" });
  const [installing, setInstalling] = useState<"download" | "install" | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const checkForUpdates = useCallback(async () => {
    if (!IS_DESKTOP) {
      setCheck({ status: "error", message: "Updates are only available in the desktop app." });
      return;
    }
    setInstallError(null);
    setCheck({ status: "checking" });
    try {
      const info = await checkAppUpdate();
      setCheck({ status: "ready", info });
      setVersion(info.currentVersion);
    } catch (caught) {
      setCheck({ status: "error", message: `Could not check for updates: ${errorText(caught)}` });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (IS_DESKTOP) {
      // The update check reports the version too, when it succeeds.
      void getVersion()
        .then((found) => {
          if (!cancelled) setVersion(found);
        })
        .catch(() => {});
    }
    void checkForUpdates();
    return () => {
      cancelled = true;
    };
  }, [checkForUpdates]);

  const install = async () => {
    setConfirming(false);
    setInstallError(null);
    setInstalling("download");
    try {
      const download = await downloadAppUpdate();
      setInstalling("install");
      await installAppUpdate(download.path);
    } catch (caught) {
      setInstalling(null);
      setInstallError(`Could not install the update: ${errorText(caught)}`);
    }
  };

  const info = check.status === "ready" ? check.info : null;
  const available = Boolean(info?.updateAvailable);
  const automatic = getPlatformCapabilities(platform).automaticAppUpdates;
  const problem =
    installError ??
    (check.status === "error" ? check.message : null) ??
    (available && !info?.assetName
      ? automatic
        ? "This release has no installer yet. Use the release page."
        : automaticUpdateUnavailableReason(platform)
      : null) ??
    (available ? (blockedReason ?? null) : null);

  return (
    <div className="about-section">
      <div className="about-head">
        <div>
          <div className="about-version">enKode {version || "…"}</div>
          <div className="note">
            Engine {engineCommit || "unknown"}, {platformLabel(platform)}
          </div>
        </div>
        <Button variant="ghost" onClick={onReport}>
          Report a problem
        </Button>
        <Button variant="ghost" title={REPOSITORY_URL} onClick={() => void openExternal(REPOSITORY_URL)}>
          Open repository
        </Button>
      </div>

      <section className="settings-section">
        <div className="about-head">
          <h3>Updates</h3>
          <Pill tone={check.status !== "ready" ? "neutral" : available ? "run" : "ok"}>
            {check.status === "checking"
              ? "Checking"
              : check.status === "error"
                ? "Check failed"
                : available
                  ? `Version ${info!.latestVersion} is available`
                  : "Up to date"}
          </Pill>
        </div>
        {problem ? (
          <div className="engine-warning" role="alert">
            {problem}
          </div>
        ) : null}
        <div className="settings-inline">
          <Button
            variant="ghost"
            disabled={check.status === "checking" || Boolean(installing)}
            onClick={() => void checkForUpdates()}
          >
            {check.status === "checking" ? "Checking…" : "Check for updates"}
          </Button>
          {info?.releaseUrl ? (
            <Button variant="ghost" onClick={() => void openExternal(info.releaseUrl!)}>
              Release page
            </Button>
          ) : null}
          {available && automatic ? (
            <Button
              variant="primary"
              disabled={!info?.assetName || Boolean(blockedReason) || Boolean(installing)}
              title={blockedReason}
              onClick={() => setConfirming(true)}
            >
              {installing === "download" ? "Downloading…" : installing === "install" ? "Installing…" : "Install update…"}
            </Button>
          ) : null}
        </div>
        {info?.notes ? (
          <details className="update-notes" open={available}>
            <summary>Release notes</summary>
            <pre>{info.notes}</pre>
          </details>
        ) : null}
      </section>

      {confirming && info ? (
        <ConfirmDialog
          title={`Install enKode ${info.latestVersion}?`}
          description="enKode downloads the installer, checks its SHA-256, closes, installs and opens again. Films and settings stay."
          confirmLabel="Install update"
          onConfirm={() => {
            if (blockedReason) setConfirming(false);
            else void install();
          }}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}

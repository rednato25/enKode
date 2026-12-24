import { useCallback, useEffect, useState } from "react";
import type { Film } from "../data/types";
import { detectEnvironment, IS_DESKTOP, notifyJob, readLocalTvdbKey } from "../lib/bridge";
import { errorText } from "../lib/errors";
import {
  detectBrowserPlatform,
  normalizePlatform,
  type RuntimePlatform,
} from "../lib/platform";
import {
  FALLBACK_SETTINGS,
  loadSavedSettings,
  mergeSettings,
  saveSettings,
  settingsFromEnvironment,
  type BridgeSettings,
} from "../lib/settings";

/** Saved settings merged over the detected environment. */
export function useAppSettings() {
  const [paths, setPaths] = useState<BridgeSettings>(FALLBACK_SETTINGS);
  const [ready, setReady] = useState(!IS_DESKTOP);
  const [platform, setPlatform] = useState<RuntimePlatform>(() => detectBrowserPlatform());

  useEffect(() => {
    if (!IS_DESKTOP) return;
    let cancelled = false;
    void (async () => {
      try {
        const [environment, localTvdbKey] = await Promise.all([
          detectEnvironment(),
          readLocalTvdbKey().catch(() => null),
        ]);
        if (cancelled) return;
        setPlatform(normalizePlatform(environment.platform));
        const detected = settingsFromEnvironment(environment);
        detected.tvdbApiKey = localTvdbKey?.trim() ?? "";
        const merged = mergeSettings(detected, loadSavedSettings());
        setPaths(merged);
        // Persist a one-time seeded TVDB key so later launches keep it even if the seed file is removed.
        saveSettings(merged);
      } catch (caught) {
        console.error("Path detection failed", caught);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback((next: BridgeSettings) => {
    saveSettings(next);
    setPaths(next);
  }, []);

  return {
    paths,
    /** Environment detection finished; always true in demo mode. */
    ready,
    platform,
    /** Every path the workspace needs is set. */
    configured: Boolean(
      paths.workDir.trim() && paths.toolsDir.trim() && paths.filmPy.trim() && paths.python.trim(),
    ),
    save,
  };
}

export async function sendTestNotification(
  enabled: boolean,
  film: Film | undefined,
  pushToast: (message: string) => void,
): Promise<void> {
  if (!IS_DESKTOP) {
    pushToast("Notifications only work in the desktop app.");
    return;
  }
  if (!enabled) {
    pushToast("Notifications are turned off in Settings.");
    return;
  }
  try {
    await notifyJob({
      title: "enKode test",
      body: film
        ? `Test notification for ${film.title}. Click for the film.`
        : "Test notification.",
      filmId: film?.id ?? "",
      filmTitle: film?.title ?? "enKode",
      label: "test",
      logPath: "",
      ok: true,
    });
    pushToast("Test notification sent.");
  } catch (caught) {
    pushToast(`Could not send the notification: ${errorText(caught)}`);
  }
}

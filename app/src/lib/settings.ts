import type { EnvironmentInfo } from "./bridge";

export interface BridgeSettings {
  workDir: string;
  toolsDir: string;
  filmPy: string;
  python: string;
  vsview: string;
  notifications: boolean;
  tmdbApiKey: string;
  tvdbApiKey: string;
}

const STORAGE_KEY = "enkode.paths.v1";

export const FALLBACK_SETTINGS: BridgeSettings = {
  workDir: "",
  toolsDir: "",
  filmPy: "",
  python: "",
  vsview: "",
  notifications: true,
  tmdbApiKey: "",
  tvdbApiKey: "",
};

export function settingsFromEnvironment(environment: EnvironmentInfo): BridgeSettings {
  return {
    workDir: environment.workDir || FALLBACK_SETTINGS.workDir,
    toolsDir: environment.toolsDir || FALLBACK_SETTINGS.toolsDir,
    filmPy: environment.filmPy || FALLBACK_SETTINGS.filmPy,
    python: environment.python || FALLBACK_SETTINGS.python,
    vsview: environment.vsview || FALLBACK_SETTINGS.vsview,
    notifications: true,
    tmdbApiKey: "",
    tvdbApiKey: "",
  };
}

export function loadSavedSettings(): Partial<BridgeSettings> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BridgeSettings>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSettings(settings: BridgeSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Local settings are best-effort; the workspace still works with detected paths.
  }
}

export function mergeSettings(
  detected: BridgeSettings,
  saved: Partial<BridgeSettings> | null,
): BridgeSettings {
  if (!saved) return detected;
  return {
    workDir: saved.workDir || detected.workDir,
    toolsDir: saved.toolsDir || detected.toolsDir,
    filmPy: saved.filmPy || detected.filmPy,
    python: saved.python || detected.python,
    vsview: saved.vsview || detected.vsview,
    notifications:
      typeof saved.notifications === "boolean" ? saved.notifications : detected.notifications,
    tmdbApiKey:
      typeof saved.tmdbApiKey === "string" ? saved.tmdbApiKey : detected.tmdbApiKey,
    tvdbApiKey:
      typeof saved.tvdbApiKey === "string" ? saved.tvdbApiKey : detected.tvdbApiKey,
  };
}

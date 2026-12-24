import { useEffect, useSyncExternalStore } from "react";
import { dependencyDefinitions } from "./dependencies";
import { getPlatformCapabilities, type RuntimePlatform } from "./platform";
import type { BridgeSettings } from "./settings";
import { loadToolPathOverrides, loadToolVersions, type ToolVersionMap } from "./toolPaths";
import { checkTools, pendingUpdates, probeDependencies, type PreviousTool, type ToolUpdate } from "./toolUpdates";

const KEY = "enkode.toolUpdates.v1";
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
/** Not while the app is still loading the films. */
const FIRST_CHECK_MS = 20_000;

interface Stored {
  checkedAt: number;
  updates: ToolUpdate[];
  /** Versions the user does not want, or that failed their test. */
  skipped: ToolVersionMap;
  previous: Record<string, PreviousTool>;
}

const EMPTY: Stored = { checkedAt: 0, updates: [], skipped: {}, previous: {} };
const NONE: ToolUpdate[] = [];
let current: Stored | null = null;
const listeners = new Set<() => void>();

function read(): Stored {
  if (current) return current;
  try {
    current = { ...EMPTY, ...(JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Partial<Stored>) };
  } catch {
    current = EMPTY;
  }
  return current;
}

export function storeToolUpdates(patch: Partial<Stored>): void {
  current = { ...read(), ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Only remembered until the app closes.
  }
  listeners.forEach((listener) => listener());
}

/** For tests: forget what was read. */
export function resetToolUpdates(): void {
  current = null;
}

export const storedToolUpdates = read;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useStoredToolUpdates = (): Stored => useSyncExternalStore(subscribe, read);

/** Looks for newer tools twice a day, in the background. A failed check is silent and tried again later. */
export function useToolUpdates(settings: BridgeSettings, platform: RuntimePlatform, enabled: boolean): ToolUpdate[] {
  const active = enabled && getPlatformCapabilities(platform).automaticToolUpdates;
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const check = async () => {
      if (Date.now() - read().checkedAt < CHECK_EVERY_MS) return;
      try {
        const statuses = await probeDependencies(dependencyDefinitions(settings, loadToolPathOverrides(), platform));
        const states = await checkTools(
          statuses.filter((status) => status.ok),
          loadToolVersions(),
        );
        const answered = Object.values(states).some((state) => state.status === "current" || state.status === "available");
        if (cancelled || !answered) return;
        storeToolUpdates({ checkedAt: Date.now(), updates: pendingUpdates(statuses, states, read().skipped) });
      } catch {
        // Offline, for example.
      }
    };
    const first = window.setTimeout(() => void check(), FIRST_CHECK_MS);
    const interval = window.setInterval(() => void check(), 60 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [active, platform, settings]);
  const { updates } = useStoredToolUpdates();
  return active ? updates : NONE;
}

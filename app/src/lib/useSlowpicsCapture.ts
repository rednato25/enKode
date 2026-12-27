import { useEffect, useRef } from "react";
import type { Film } from "../data/types";
import { addProofLink, addSlowpicsLink, scanVsviewUploads } from "./bridge";
import { errorText } from "./errors";
import type { BridgeSettings } from "./settings";
import { uploadTargetFilm } from "./slowpics";
import { addTrackerSlowpicsLink } from "./tracker";
import { changeTracker } from "./trackerSync";

export const SLOWPICS_SCAN_INTERVAL_MS = 4000;

export interface UseSlowpicsCaptureOptions {
  enabled: boolean;
  films: Film[];
  paths: BridgeSettings;
  editorDirty: boolean;
  refreshWorkspace: () => Promise<void>;
  pushToast: (message: string) => void;
}

/**
 * Capture slow.pics links from VSView logs started by enKode and persist them
 * to the film and the tracker. The Rust command caches log contents by length
 * and modification time, so the 4 s poll only stats files and never re-reads
 * unchanged logs. Capture continues while another encode, queue, test, or
 * comparison task is running: an upload must be saved as soon as VSView
 * reports it. Only a hidden window defers scanning, and a dirty editor defers
 * the workspace refresh (never the film.json/tracker write).
 */
export function useSlowpicsCapture({
  enabled,
  films,
  paths,
  editorDirty,
  refreshWorkspace,
  pushToast,
}: UseSlowpicsCaptureOptions): void {
  const latest = useRef({ films, editorDirty });
  latest.current = { films, editorDirty };
  const seenRef = useRef<Set<string>>(new Set());
  /** Last failure told to the user, per link. */
  const failedRef = useRef<Map<string, string>>(new Map());
  const needsRefresh = useRef(false);
  const filmsKey = films
    .map((film) => film.path ?? "")
    .filter(Boolean)
    .sort()
    .join("\n");
  const { filmPy, python, workDir } = paths;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let working = false;

    const tick = async () => {
      const { films: currentFilms } = latest.current;
      if (cancelled || working || document.hidden) return;
      const known = currentFilms.filter((film) => Boolean(film.path));
      if (!known.length) return;
      working = true;
      let changed = false;
      try {
        const uploads = await scanVsviewUploads(
          known.map((film) => film.path).filter((path): path is string => Boolean(path)),
        );
        for (const upload of uploads) {
          if (cancelled) return;
          if (seenRef.current.has(upload.url)) continue;
          const target = uploadTargetFilm(upload, known);
          if (!target?.path) continue;
          if ((target.slowPicsLinks ?? []).includes(upload.url)) {
            seenRef.current.add(upload.url);
            continue;
          }
          try {
            if (upload.proof === "reupscaled") {
              await addProofLink(python, filmPy, target.path, upload.url, upload.proof);
            } else {
              await addSlowpicsLink(python, filmPy, target.path, upload.url);
            }
            seenRef.current.add(upload.url);
            failedRef.current.delete(upload.url);
            let trackerError: unknown = null;
            try {
              const id = target.release ?? target.id;
              const now = new Date().toISOString();
              await changeTracker(workDir, (database) => addTrackerSlowpicsLink(database, id, upload.url, now));
            } catch (caught) {
              trackerError = caught;
            }
            pushToast(`Slow.pics link saved to ${target.title}.`);
            if (trackerError) {
              pushToast(`Tracker copy was not updated: ${errorText(trackerError)}`);
            }
            changed = true;
          } catch (caught) {
            // The next scan tries again; say it once per reason, not every 4 seconds.
            const reason = errorText(caught);
            if (failedRef.current.get(upload.url) !== reason) {
              failedRef.current.set(upload.url, reason);
              pushToast(`Could not save the slow.pics link to ${target.title}: ${reason} It is tried again in the background.`);
            }
          }
        }
        if (changed) needsRefresh.current = true;
        // Do not reload an active form while the user has unsaved work. The
        // link is already in film.json and the tracker; refresh after the
        // editor becomes clean (the next tick retries).
        if (needsRefresh.current && !latest.current.editorDirty) {
          needsRefresh.current = false;
          await refreshWorkspace();
        }
      } catch (caught) {
        console.error("Could not scan VSView upload links", caught);
      } finally {
        working = false;
      }
    };

    const wake = () => {
      if (!document.hidden) void tick();
    };
    void tick();
    const interval = window.setInterval(() => void tick(), SLOWPICS_SCAN_INTERVAL_MS);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [enabled, filmsKey, filmPy, python, workDir, pushToast, refreshWorkspace]);
}

import { useCallback, useRef, useState } from "react";
import type { MuxPreflightMode } from "../components/MuxPreflightDialog";
import { idsState } from "../components/tags/IdsLine";
import type { Film } from "../data/types";
import {
  IS_DESKTOP,
  readFilmBundle,
  readMuxPreflight,
  type CommandResult,
} from "../lib/bridge";
import { errorText } from "../lib/errors";
import { preflightReport } from "../lib/preflight";
import { previewEncodeCrf } from "../lib/queue";
import type { BridgeSettings } from "../lib/settings";

interface MuxPreflightState {
  mode: MuxPreflightMode;
  /** Only audio and mux are left. */
  resume: boolean;
  /** The encode stops before audio and mux. */
  noMux: boolean;
  film: Film;
  check: CommandResult | null;
  diskFree: number | null;
  loading: boolean;
  error?: string;
  /** Runs when the user confirms; also identifies the request. */
  pending: () => void;
}

export interface MuxPreflightRequest {
  film?: Film;
  /** The CRF being chosen in the encode form; shown without saving it yet. */
  encodeCrf?: number | null;
  /** Continue a finished video with audio and mux. */
  resume?: boolean;
  /** Stop after the video. */
  noMux?: boolean;
}

export type RequestMuxPreflight = (
  mode: MuxPreflightMode,
  pending: () => void,
  request?: MuxPreflightRequest,
) => void;

export type MuxPreflightController = ReturnType<typeof useMuxPreflight>;

/**
 * The check before a mux, an encode or a queue entry. When it finds nothing to decide, the action starts by itself:
 * the dialog stays only for problems, warnings, a file that is replaced and missing IDs.
 */
export function useMuxPreflight(paths: BridgeSettings, selectedFilm: Film | undefined) {
  const [preflight, setPreflight] = useState<MuxPreflightState | null>(null);
  /** The request on screen; null once it was confirmed or cancelled. */
  const waiting = useRef<(() => void) | null>(null);

  const requestPreflight = useCallback<RequestMuxPreflight>(
    (mode, pending, request = {}) => {
      const film = request.film ?? selectedFilm;
      if (!film?.path) return;
      const filmPath = film.path;
      if (!IS_DESKTOP) {
        pending();
        return;
      }
      const withPreview = (candidate: Film): Film =>
        mode === "mux" ? candidate : previewEncodeCrf(candidate, request.encodeCrf);
      /** Ignored once the dialog was closed or opened again for something else. */
      const finish = (result: Partial<MuxPreflightState>) =>
        setPreflight((current) =>
          current && current.film.id === film.id && current.pending === pending
            ? { ...current, ...result, loading: false }
            : current,
        );
      waiting.current = pending;
      setPreflight({
        mode,
        resume: Boolean(request.resume),
        noMux: Boolean(request.noMux),
        film: withPreview(film),
        check: null,
        diskFree: null,
        loading: true,
        pending,
      });
      void Promise.all([
        readMuxPreflight(paths.python, paths.filmPy, filmPath),
        readFilmBundle(filmPath).catch(() => null),
      ])
        .then(([info, bundle]) => {
          const freshFilm = bundle
            ? {
                ...film,
                audioFiles: bundle.audioFiles,
                subtitleFiles: bundle.subtitleFiles,
                hasFinal: bundle.rootFiles.includes(film.finalName ?? ""),
              }
            : film;
          if (waiting.current !== pending) return;
          const shown = withPreview(freshFilm);
          const scope = { resume: Boolean(request.resume), noMux: Boolean(request.noMux) };
          const { problems, warnings } = preflightReport(shown, mode, info.check, scope);
          if (!problems.length && !warnings.length && (scope.noMux || !idsState(shown).missing)) {
            waiting.current = null;
            setPreflight(null);
            pending();
            return;
          }
          finish({ film: shown, check: info.check, diskFree: info.diskFree });
        })
        .catch((caught: unknown) => {
          finish({ check: null, diskFree: null, error: errorText(caught) });
        });
    },
    [paths.filmPy, paths.python, selectedFilm],
  );

  const cancelPreflight = useCallback(() => {
    waiting.current = null;
    setPreflight(null);
  }, []);

  const confirmPreflight = useCallback(() => {
    if (!preflight) return;
    waiting.current = null;
    setPreflight(null);
    preflight.pending();
  }, [preflight]);

  return {
    preflight,
    requestPreflight,
    cancelPreflight,
    confirmPreflight,
  };
}

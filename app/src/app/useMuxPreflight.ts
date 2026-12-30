import { useCallback, useRef, useState } from "react";
import type { MuxPreflightMode } from "../components/MuxPreflightDialog";
import type { Film } from "../data/types";
import {
  IS_DESKTOP,
  readFilmBundle,
  readMuxPreflight,
  type CommandResult,
} from "../lib/bridge";
import { errorText } from "../lib/errors";
import { previewEncodeCrf } from "../lib/queue";
import type { BridgeSettings } from "../lib/settings";
import type { RunningAction } from "./types";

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

interface MuxReceiptState {
  mode: Exclude<MuxPreflightMode, "queue" | "queueMux">;
  film: Film;
}

/** The action whose success each kind of receipt waits for. */
const RECEIPT_LABEL: Record<MuxReceiptState["mode"], string> = {
  mux: "Run mux",
  encode: "Start encode",
};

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

/** The manifest check before a mux, and the receipt after it. */
export function useMuxPreflight(paths: BridgeSettings, selectedFilm: Film | undefined) {
  const [preflight, setPreflight] = useState<MuxPreflightState | null>(null);
  const [receipt, setReceipt] = useState<MuxReceiptState | null>(null);
  const pendingReceipt = useRef<MuxReceiptState | null>(null);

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
          finish({ film: withPreview(freshFilm), check: info.check, diskFree: info.diskFree });
        })
        .catch((caught: unknown) => {
          finish({ check: null, diskFree: null, error: errorText(caught) });
        });
    },
    [paths.filmPy, paths.python, selectedFilm],
  );

  const cancelPreflight = useCallback(() => setPreflight(null), []);

  const confirmPreflight = useCallback(() => {
    if (!preflight) return;
    const { mode, film, noMux } = preflight;
    // Without a mux there is no final MKV to show.
    if (mode !== "queue" && mode !== "queueMux" && !noMux) pendingReceipt.current = { mode, film };
    setPreflight(null);
    preflight.pending();
  }, [preflight]);

  /** Show the receipt once the confirmed mux or encode has succeeded. */
  const settleReceipt = useCallback((action: RunningAction, ok: boolean) => {
    if (action.label !== RECEIPT_LABEL.mux && action.label !== RECEIPT_LABEL.encode) return;
    const pending = pendingReceipt.current;
    pendingReceipt.current = null;
    if (ok && pending?.film.id === action.filmId && action.label === RECEIPT_LABEL[pending.mode]) {
      setReceipt(pending);
    }
  }, []);

  const closeReceipt = useCallback(() => setReceipt(null), []);

  return {
    preflight,
    receipt,
    requestPreflight,
    cancelPreflight,
    confirmPreflight,
    settleReceipt,
    closeReceipt,
  };
}

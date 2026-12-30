import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Film, TabKey } from "../data/types";
import { savedRate } from "../lib/batch";
import { IS_DESKTOP } from "../lib/bridge";
import type { DialogActions } from "./useAppDialogs";
import { useShallowStable } from "../lib/useStable";
import { NEW_FILM_ID } from "./useNewFilm";

interface NavigationOptions {
  films: Film[];
  selectedFilm: Film | undefined;
  selectedFilmId: string | null;
  setSelectedFilmId: (filmId: string) => void;
  queueOpen: boolean;
  batchOpen: boolean;
  dialog: DialogActions;
  /** Runs the change now, or after unsaved edits are dealt with. */
  guard: (action: () => void) => void;
  pushToast: (message: string) => void;
}

/** Which bulk step Batch opens with. It only opens the dialog; nothing is queued. */
export type BatchIntent = "tests" | "encodes";

/** How Batch was last opened. A new object each time, so the page can react to it. */
export interface BatchRequest {
  /** Rows to select; empty: none. */
  filmIds: string[];
  intent?: BatchIntent;
}

/** What was typed on Encode and is not saved yet; it survives a visit to another tab, for example to add IDs. */
export interface EncodeDraft {
  rate?: string;
  noMux?: boolean;
  /** The start form is open over a finished encode. */
  reencode?: boolean;
}

/** A draft belongs to the rate it was typed over and to the encode it would replace. */
const encodeDraftBase = (film: Film) => [film.encodeRc, savedRate(film), film.encodeFinishedAt ?? ""].join("|");

export type NavigationController = ReturnType<typeof useNavigation>;

/** Moves between films, tabs, the queue page and the Batch page. */
export function useNavigation({
  films,
  selectedFilm,
  selectedFilmId,
  setSelectedFilmId,
  queueOpen,
  batchOpen,
  dialog,
  guard,
  pushToast,
}: NavigationOptions) {
  const [tabsByFilm, setTabsByFilm] = useState<Record<string, TabKey>>({});
  const [batchRequest, setBatchRequest] = useState<BatchRequest>({ filmIds: [] });
  const pageOpen = queueOpen || batchOpen;
  // Read when needed, so progress updates do not make new callbacks.
  const knownFilms = useRef(films);
  knownFilms.current = films;
  const [encodeDrafts, setEncodeDrafts] = useState<Record<string, EncodeDraft & { base: string }>>({});
  const activeTab = selectedFilm
    ? (tabsByFilm[selectedFilm.id] ?? selectedFilm.defaultTab)
    : undefined;

  // The next step picks the tab once, when a film is opened. After that only the
  // user changes it: a job that ends must not swap the page being read.
  const openedId = selectedFilm?.id;
  const openedTab = selectedFilm?.defaultTab;
  useEffect(() => {
    if (!openedId || !openedTab) return;
    setTabsByFilm((current) => (current[openedId] ? current : { ...current, [openedId]: openedTab }));
  }, [openedId, openedTab]);

  const selectFilm = useCallback(
    (filmId: string) => {
      if (filmId === selectedFilmId && !pageOpen) return;
      guard(() => {
        dialog.close("queue");
        dialog.close("batch");
        setSelectedFilmId(filmId);
      });
    },
    [dialog, guard, pageOpen, selectedFilmId, setSelectedFilmId],
  );

  const selectTab = useCallback(
    (tab: TabKey) => {
      if (!selectedFilm) return;
      if (tab === activeTab && !pageOpen) return;
      guard(() => {
        dialog.close("queue");
        dialog.close("batch");
        setTabsByFilm((current) => ({ ...current, [selectedFilm.id]: tab }));
      });
    },
    [activeTab, dialog, guard, pageOpen, selectedFilm],
  );

  /** Another film, on a tab of choice. */
  const openFilmTab = useCallback(
    (filmId: string, tab: TabKey) => {
      if (filmId === selectedFilmId) {
        selectTab(tab);
        return;
      }
      guard(() => {
        dialog.close("queue");
        dialog.close("batch");
        setTabsByFilm((current) => ({ ...current, [filmId]: tab }));
        setSelectedFilmId(filmId);
      });
    },
    [dialog, guard, selectTab, selectedFilmId, setSelectedFilmId],
  );

  const openHistoryFilm = useCallback(
    (filmId: string) => {
      if (!knownFilms.current.some((film) => film.id === filmId)) {
        pushToast("That film is no longer in the work folder.");
        return;
      }
      dialog.close("jobs");
      selectFilm(filmId);
    },
    [dialog, pushToast, selectFilm],
  );

  const openQueue = useCallback(() => {
    if (!queueOpen) guard(dialog.openQueue);
  }, [dialog, guard, queueOpen]);

  const toggleQueue = useCallback(() => {
    if (queueOpen) dialog.close("queue");
    else openQueue();
  }, [dialog, openQueue, queueOpen]);

  const openBatch = useCallback(
    (filmIds: string[] = [], intent?: BatchIntent) =>
      guard(() => {
        setBatchRequest({ filmIds, intent });
        dialog.openBatch();
      }),
    [dialog, guard],
  );

  const toggleBatch = useCallback(() => {
    if (batchOpen) guard(() => dialog.close("batch"));
    else openBatch();
  }, [batchOpen, dialog, guard, openBatch]);

  const draftId = selectedFilm?.id;
  const draftBase = selectedFilm ? encodeDraftBase(selectedFilm) : "";
  const stored = draftId ? encodeDrafts[draftId] : undefined;
  const encodeDraft = stored?.base === draftBase ? stored : undefined;
  const changeEncodeDraft = useCallback(
    (patch: EncodeDraft) => {
      if (!draftId) return;
      setEncodeDrafts((current) => {
        const known = current[draftId];
        return { ...current, [draftId]: { ...(known?.base === draftBase ? known : {}), ...patch, base: draftBase } };
      });
    },
    [draftBase, draftId],
  );
  const openReencode = useCallback(() => changeEncodeDraft({ reencode: true }), [changeEncodeDraft]);
  /** The encode starts, or the user goes back to the finished one: nothing of the form is left. */
  const closeReencode = useCallback(() => {
    if (draftId) setEncodeDrafts(({ [draftId]: _done, ...rest }) => rest);
  }, [draftId]);

  return useShallowStable({
    activeTab,
    selectFilm,
    selectTab,
    openFilmTab,
    openHistoryFilm,
    openQueue,
    toggleQueue,
    openBatch,
    toggleBatch,
    batchRequest,
    encodeDraft,
    changeEncodeDraft,
    reencoding: Boolean(encodeDraft?.reencode),
    openReencode,
    closeReencode,
  });
}

interface NotificationClickPayload {
  filmId: string;
  filmTitle: string;
  label: string;
  logPath: string;
  ok: boolean;
}

/** A click on a job notification: show its film, and the log when it failed. */
export function useNotificationClicks(
  dialog: DialogActions,
  guard: (action: () => void) => void,
  setSelectedFilmId: (filmId: string) => void,
): void {
  useEffect(() => {
    if (!IS_DESKTOP) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const show = (payload: NotificationClickPayload) => {
      for (const name of ["queue", "batch", "tracker", "jobs", "commands"] as const) dialog.close(name);
      dialog.closeForms();
      if (payload.filmId && payload.filmId !== NEW_FILM_ID) setSelectedFilmId(payload.filmId);
      if (!payload.ok && payload.logPath) {
        dialog.openLog({
          title: `${payload.label}: ${payload.filmTitle}`,
          path: payload.logPath,
          live: false,
        });
      } else {
        dialog.close("log");
      }
    };
    void listen<NotificationClickPayload>("notification-clicked", ({ payload }) =>
      guard(() => show(payload)),
    )
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch((caught: unknown) => {
        console.error("Could not register the notification listener", caught);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [dialog, guard, setSelectedFilmId]);
}

import { useMemo, useReducer } from "react";
import type { SettingsTab } from "../screens/SettingsDialog";
import type { LogDialogState, StopTarget } from "./types";

/** What is open on top of the film workspace. The queue and Batch are pages, not modals: at most one is open. */
export interface DialogState {
  newFilm: boolean;
  sourceCompare: boolean;
  settings: SettingsTab | null;
  stop: StopTarget | null;
  log: LogDialogState | null;
  queue: boolean;
  batch: boolean;
  storage: boolean;
  tracker: boolean;
  jobs: boolean;
  commands: boolean;
  shortcuts: boolean;
  /** Report a problem, about the job with this id or about none. */
  report: { job: string | null } | null;
}

export type DialogName = keyof DialogState;
type ToggleName = "sourceCompare" | "tracker" | "jobs" | "commands" | "shortcuts" | "storage";

export type DialogAction =
  | { type: "open"; name: ToggleName }
  | { type: "toggle"; name: ToggleName }
  | { type: "close"; name: DialogName }
  | { type: "closeForms" }
  | { type: "closeDialogs" }
  | { type: "openQueue" }
  | { type: "openBatch" }
  | { type: "openNewFilm" }
  | { type: "openSettings"; tab: SettingsTab }
  | { type: "openStop"; target: StopTarget }
  | { type: "openReport"; job: string | null }
  | { type: "openLog"; log: LogDialogState }
  | { type: "showJobLog"; log: LogDialogState }
  | { type: "settleLog"; path: string; close: boolean; title?: string };

export const NO_DIALOGS: DialogState = {
  newFilm: false,
  sourceCompare: false,
  settings: null,
  stop: null,
  log: null,
  queue: false,
  batch: false,
  storage: false,
  tracker: false,
  jobs: false,
  commands: false,
  shortcuts: false,
  report: null,
};

/** Create film, Settings and the stop confirmation: at most one is open. */
const FORMS_CLOSED = { newFilm: false, settings: null, stop: null } satisfies Partial<DialogState>;

function changes(state: DialogState, action: DialogAction): Partial<DialogState> {
  switch (action.type) {
    case "open":
      return { [action.name]: true };
    case "toggle":
      return { [action.name]: !state[action.name] };
    case "close":
      return { [action.name]: NO_DIALOGS[action.name] };
    case "closeForms":
      return FORMS_CLOSED;
    case "closeDialogs":
      return { ...NO_DIALOGS, queue: state.queue, batch: state.batch };
    case "openQueue":
      return { ...FORMS_CLOSED, log: null, batch: false, queue: true };
    case "openBatch":
      return { ...FORMS_CLOSED, log: null, queue: false, batch: true };
    case "openNewFilm":
      return { ...FORMS_CLOSED, log: null, queue: false, newFilm: true };
    case "openSettings":
      return { ...FORMS_CLOSED, log: null, settings: action.tab };
    case "openStop":
      return { ...FORMS_CLOSED, log: null, stop: action.target };
    case "openReport":
      return { ...FORMS_CLOSED, log: null, commands: false, report: { job: action.job } };
    case "openLog":
      return { log: action.log };
    case "showJobLog":
      return { ...FORMS_CLOSED, queue: false, log: action.log };
    case "settleLog":
      if (state.log?.path !== action.path) return {};
      return { log: action.close ? null : { ...state.log, title: action.title ?? state.log.title, live: false } };
  }
}

export function dialogReducer(state: DialogState, action: DialogAction): DialogState {
  const next = { ...state, ...changes(state, action) };
  const same = (Object.keys(next) as DialogName[]).every((name) => next[name] === state[name]);
  return same ? state : next;
}

export interface DialogActions {
  open: (name: ToggleName) => void;
  toggle: (name: ToggleName) => void;
  close: (name: DialogName) => void;
  /** Close Create film, Settings and the stop confirmation. */
  closeForms: () => void;
  /** Close every dialog and leave the open page. */
  closeDialogs: () => void;
  openQueue: () => void;
  openBatch: () => void;
  openNewFilm: () => void;
  openSettings: (tab: SettingsTab) => void;
  openStop: (target: StopTarget) => void;
  openReport: (job?: string | null) => void;
  /** Open a log and leave everything else as it is. */
  openLog: (log: LogDialogState) => void;
  /** Open a log over the film workspace: closes the forms and the queue page. */
  showJobLog: (log: LogDialogState) => void;
  /** The job behind a log ended: stop following it, or close it. `title` renames it. */
  settleLog: (path: string, close: boolean, title?: string) => void;
}

/** `actions` never changes identity, so it is safe in dependency lists. */
export function useAppDialogs(): { dialogs: DialogState; actions: DialogActions } {
  const [dialogs, dispatch] = useReducer(dialogReducer, NO_DIALOGS);
  const actions = useMemo<DialogActions>(
    () => ({
      open: (name) => dispatch({ type: "open", name }),
      toggle: (name) => dispatch({ type: "toggle", name }),
      close: (name) => dispatch({ type: "close", name }),
      closeForms: () => dispatch({ type: "closeForms" }),
      closeDialogs: () => dispatch({ type: "closeDialogs" }),
      openQueue: () => dispatch({ type: "openQueue" }),
      openBatch: () => dispatch({ type: "openBatch" }),
      openNewFilm: () => dispatch({ type: "openNewFilm" }),
      openSettings: (tab) => dispatch({ type: "openSettings", tab }),
      openStop: (target) => dispatch({ type: "openStop", target }),
      openReport: (job = null) => dispatch({ type: "openReport", job }),
      openLog: (log) => dispatch({ type: "openLog", log }),
      showJobLog: (log) => dispatch({ type: "showJobLog", log }),
      settleLog: (path, close, title) => dispatch({ type: "settleLog", path, close, title }),
    }),
    [],
  );
  return { dialogs, actions };
}

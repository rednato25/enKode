import { act } from "@testing-library/react";

/** Stand-ins for the @tauri-apps modules the UI imports directly. */

type Listener = (event: { payload: unknown }) => void;

const listeners = new Map<string, Set<Listener>>();

export const fakeTauri = {
  /** What the next file picker returns. */
  pickedFiles: null as string | string[] | null,
  openedUrls: [] as string[],
};

export function resetFakeTauri(): void {
  listeners.clear();
  dropHandlers.clear();
  fakeTauri.pickedFiles = null;
  fakeTauri.openedUrls = [];
}

/** Deliver a backend event (tray exit, notification click) to the app. */
export function emitTauriEvent(name: string, payload: unknown = null): void {
  for (const listener of [...(listeners.get(name) ?? [])]) listener({ payload });
}

export const eventModule = {
  listen: async (name: string, listener: Listener) => {
    const set = listeners.get(name) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(name, set);
    return () => {
      set.delete(listener);
    };
  },
};

export const appModule = { getVersion: async () => "0.0.0-test" };

type DropHandler = (event: { payload: { type: string; paths: string[] } }) => void;
const dropHandlers = new Set<DropHandler>();

export const webviewModule = {
  getCurrentWebviewWindow: () => ({
    onDragDropEvent: async (handler: DropHandler) => {
      dropHandlers.add(handler);
      return () => {
        dropHandlers.delete(handler);
      };
    },
  }),
};

/** Drop files on the window, like the shell reports it. */
export async function emitFileDrop(paths: string[]): Promise<void> {
  await act(async () => {
    for (const handler of [...dropHandlers]) handler({ payload: { type: "drop", paths } });
  });
}

export const dialogModule = { open: async () => fakeTauri.pickedFiles };

export const openerModule = {
  openUrl: async (url: string) => {
    fakeTauri.openedUrls.push(url);
  },
};

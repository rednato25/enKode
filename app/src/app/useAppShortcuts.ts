import { useEffect, useRef, type RefObject } from "react";
import { getActiveEditor } from "../lib/editorGuard";
import { isAnyModalOpen } from "../lib/modalStack";

interface ShortcutOptions {
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Must keep its identity. */
  openCommands: () => void;
  newFilm: () => void;
  /** Must keep its identity while nothing changes. */
  toggleBatch: () => void;
  /** Open the film above (-1) or below (1) in the list. */
  stepFilm: (direction: 1 | -1) => void;
  /** Open a tab by its position, from 0. */
  openTab: (index: number) => void;
  showShortcuts: () => void;
  openQueue: () => void;
  openSettings: () => void;
  pushToast: (message: string) => void;
}

/** The app-wide keys. ShortcutsDialog lists them for the user. */
export function useAppShortcuts({
  searchInputRef,
  openCommands,
  newFilm,
  toggleBatch,
  stepFilm,
  openTab,
  showShortcuts,
  openQueue,
  openSettings,
  pushToast,
}: ShortcutOptions): void {
  useEffect(() => {
    const handleSaveKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (isAnyModalOpen()) return;
      const editor = getActiveEditor();
      if (!editor?.dirty) return;
      if (!editor.canSave) {
        pushToast("Fix the form errors, or wait for the current job, before saving.");
        return;
      }
      void Promise.resolve(editor.save());
    };

    window.addEventListener("keydown", handleSaveKey);
    return () => window.removeEventListener("keydown", handleSaveKey);
  }, [pushToast]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isAnyModalOpen()) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        openCommands();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [openCommands, searchInputRef]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "n") return;
      if (isAnyModalOpen()) return;
      event.preventDefault();
      newFilm();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [newFilm]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "b" || isAnyModalOpen()) return;
      event.preventDefault();
      toggleBatch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleBatch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || isAnyModalOpen()) return;
      const open =
        event.key === "," && !event.shiftKey
          ? openSettings
          : event.key.toLowerCase() === "q" && event.shiftKey
            ? openQueue
            : null;
      if (!open) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openQueue, openSettings]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isAnyModalOpen()) return;
      const target = event.target as HTMLElement;
      const ctrl = event.ctrlKey || event.metaKey;
      if (event.altKey && !ctrl && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        // Alt+Down opens a select.
        if (target.tagName === "SELECT") return;
        event.preventDefault();
        stepFilm(event.key === "ArrowUp" ? -1 : 1);
      } else if (ctrl && !event.altKey && !event.shiftKey && /^[1-8]$/.test(event.key)) {
        event.preventDefault();
        openTab(Number(event.key) - 1);
      } else if (event.key === "?" && !ctrl && !event.altKey && !isTextField(target)) {
        event.preventDefault();
        showShortcuts();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openTab, showShortcuts, stepFilm]);
}

function isTextField(element: HTMLElement): boolean {
  return ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName) || element.isContentEditable;
}

/** Focus the control that opened a dialog once that dialog has closed. */
export function useReturnFocus(open: boolean, target: () => HTMLElement | null | undefined): void {
  const wasOpen = useRef(false);
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    if (wasOpen.current && !open) targetRef.current()?.focus();
    wasOpen.current = open;
  }, [open]);
}

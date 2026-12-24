import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

export type EditorSaveResult = boolean | void | Promise<boolean | void>;

export interface ActiveEditor {
  dirty: boolean;
  canSave: boolean;
  label: string;
  save: () => EditorSaveResult;
  discard: () => void;
}

export interface EditorMeta {
  dirty: boolean;
  canSave: boolean;
  label: string;
}

interface EditorRegistration {
  editor: ActiveEditor;
  modal: boolean;
}

let registrations: EditorRegistration[] = [];
let active: ActiveEditor | null = null;
let meta: EditorMeta | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function sameMeta(left: EditorMeta | null, right: EditorMeta | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.dirty === right.dirty && left.canSave === right.canSave && left.label === right.label;
}

function setMeta(next: EditorMeta | null): void {
  if (sameMeta(meta, next)) return;
  meta = next;
  emit();
}

function currentEditor(): ActiveEditor | null {
  for (let index = registrations.length - 1; index >= 0; index -= 1) {
    if (registrations[index].modal) return registrations[index].editor;
  }
  return registrations[registrations.length - 1]?.editor ?? null;
}

function publishActive(): void {
  const next = currentEditor();
  active = next;
  setMeta(next ? { dirty: next.dirty, canSave: next.canSave, label: next.label } : null);
}

export function registerEditor(editor: ActiveEditor, modal = false): void {
  registrations = registrations.filter((registration) => registration.editor !== editor);
  registrations.push({ editor, modal });
  publishActive();
}

export function unregisterEditor(editor: ActiveEditor): void {
  const next = registrations.filter((registration) => registration.editor !== editor);
  if (next.length === registrations.length) return;
  registrations = next;
  publishActive();
}

export function getActiveEditor(): ActiveEditor | null {
  return active;
}

export function useEditorMeta(): EditorMeta | null {
  return useSyncExternalStore(subscribe, () => meta, () => null);
}

export function useEditorRegistration(
  editor: {
    dirty: boolean;
    canSave: boolean;
    label: string;
    save: () => EditorSaveResult;
    discard: () => void;
  },
  modal = false,
): void {
  const saveRef = useRef(editor.save);
  const discardRef = useRef(editor.discard);
  saveRef.current = editor.save;
  discardRef.current = editor.discard;

  useLayoutEffect(() => {
    const registration: ActiveEditor = {
      dirty: editor.dirty,
      canSave: editor.canSave,
      label: editor.label,
      save: () => saveRef.current(),
      discard: () => discardRef.current(),
    };
    registerEditor(registration, modal);
    return () => unregisterEditor(registration);
  }, [editor.dirty, editor.canSave, editor.label, modal]);
}

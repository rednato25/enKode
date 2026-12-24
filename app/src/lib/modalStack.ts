import { useSyncExternalStore } from "react";

const stack: number[] = [];
const listeners = new Set<() => void>();
let nextModalId = 1;

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function nextModalLayerId(): number {
  const id = nextModalId;
  nextModalId += 1;
  return id;
}

export function pushModalLayer(id: number): void {
  stack.push(id);
  emit();
}

export function removeModalLayer(id: number): void {
  const index = stack.lastIndexOf(id);
  if (index >= 0) {
    stack.splice(index, 1);
    emit();
  }
}

export function isTopModalLayer(id: number): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

export function isAnyModalOpen(): boolean {
  return stack.length > 0;
}

export function useAnyModalOpen(): boolean {
  return useSyncExternalStore(subscribe, isAnyModalOpen, () => false);
}

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { vi } from "vitest";
import App from "../App";
import { ToastProvider } from "../components/Toast";
import { emitTauriEvent } from "./fakeTauri";

/** Everything below runs on fake timers that also follow the real clock. */
export async function renderApp({ films = true } = {}): Promise<UserEvent> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <ToastProvider>
      <App />
    </ToastProvider>,
  );
  if (films) await screen.findByRole("navigation", { name: "Film sections" });
  else await screen.findByText("No films found");
  // Flush the effects of the first film render (it selects the first film).
  await advance(50);
  return user;
}

/** Let the app's pollers run, for example past the 1 s exit-file poll. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export function tab(name: string): HTMLElement {
  return within(screen.getByRole("navigation", { name: "Film sections" })).getByRole("button", {
    name: new RegExp(`^${name}`),
  });
}

export function activeTab(): string {
  const nav = screen.getByRole("navigation", { name: "Film sections" });
  return nav.querySelector('[aria-current="page"]')?.firstChild?.textContent ?? "";
}

export function sidebarFilm(title: string): HTMLElement {
  return within(screen.getByRole("complementary", { name: "Films" })).getByRole("button", {
    name: new RegExp(title),
  });
}

export async function openPalette(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Commands" }));
  return screen.findByRole("dialog", { name: "Command palette" });
}

/** Run a palette command by its exact label. */
export async function runCommand(user: UserEvent, label: string): Promise<void> {
  const palette = await openPalette(user);
  const item = [...palette.querySelectorAll<HTMLButtonElement>(".commanditem")].find(
    (button) => button.querySelector(".commandlabel")?.textContent === label,
  );
  if (!item) throw new Error(`No palette command "${label}"`);
  await user.click(item);
  await waitFor(() => {
    if (screen.queryByRole("dialog", { name: "Command palette" })) throw new Error("palette open");
  });
  await advance(1);
}

/** A backend event, with the resulting state updates applied. */
export async function backendEvent(name: string, payload?: unknown): Promise<void> {
  await act(async () => emitTauriEvent(name, payload));
}

export function toasts(): string[] {
  return [...document.querySelectorAll(".toast p")].map((node) => node.textContent ?? "");
}

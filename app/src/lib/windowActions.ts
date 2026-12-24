import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type WindowAction = "minimize" | "maximize" | "close" | "drag";

export async function runWindowAction(action: WindowAction): Promise<boolean> {
  if (!isTauri()) return false;

  try {
    const appWindow = getCurrentWindow();
    switch (action) {
      case "minimize":
        await appWindow.minimize();
        break;
      case "maximize":
        await appWindow.toggleMaximize();
        break;
      case "close":
        await appWindow.close();
        break;
      case "drag":
        await appWindow.startDragging();
        break;
    }
    return true;
  } catch (error) {
    console.error("Window action failed", error);
    return false;
  }
}

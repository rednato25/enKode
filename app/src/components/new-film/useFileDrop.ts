import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEffect, useRef, useState } from "react";
import { IS_DESKTOP } from "../../lib/bridge";
import { isNewFilmVideo } from "../../lib/newFilm";

/**
 * Video files dropped on the window. `accepts` decides at the moment of the
 * drag whether this listener is the one that takes them. Returns true while
 * files are held over the window.
 */
export function useFileDrop(accepts: () => boolean, onFiles: (paths: string[]) => void): boolean {
  const [over, setOver] = useState(false);
  const handlers = useRef({ accepts, onFiles });
  handlers.current = { accepts, onFiles };

  useEffect(() => {
    if (!IS_DESKTOP) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebviewWindow()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") setOver(false);
        else if (payload.type === "enter") {
          setOver(handlers.current.accepts() && payload.paths.some(isNewFilmVideo));
        } else if (payload.type === "drop") {
          setOver(false);
          const videos = payload.paths.filter(isNewFilmVideo);
          if (videos.length && handlers.current.accepts()) handlers.current.onFiles(videos);
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((caught: unknown) => {
        // The file picker still works.
        console.error("Could not listen for dropped files", caught);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return over;
}

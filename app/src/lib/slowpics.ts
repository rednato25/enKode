import type { Film } from "../data/types";
import type { VsviewUpload } from "./bridge";

/** Resolve the film whose folder is mentioned in a VSView upload log. */
export function uploadTargetFilm(
  upload: VsviewUpload,
  films: Film[],
): Film | undefined {
  return upload.filmDirs
    .map((dir) => films.find((film) => film.path === dir))
    .find((film): film is Film => Boolean(film));
}

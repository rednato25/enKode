import type { Film } from "../data/types";
import { defaultTune } from "./encoderOptions";
import { hdrSummary } from "./hdrInfo";
import { sameValue, tuneApplicable, TUNE_KEYS, type VideoDraft } from "./videoForm";

export const DEFAULT_RESIZE = "Spline36";
export const DEFAULT_DITHER = "error_diffusion";

/** The Encoder details of a new film with this codec and tier. HDR values belong to the source and are not part of it. */
export function defaultDetails(film: Pick<Film, "codec" | "tier" | "defaultTune">): Pick<VideoDraft, "resize" | "dither" | "x265Extra" | "tune"> {
  return { resize: DEFAULT_RESIZE, dither: DEFAULT_DITHER, x265Extra: "", tune: { ...defaultTune(film.codec, film.tier), ...film.defaultTune } };
}

/** What differs from the defaults, short enough for the header of the closed section. */
export function changedDetails(film: Pick<Film, "codec" | "tier" | "defaultTune">, draft: VideoDraft): string[] {
  const defaults = defaultDetails(film);
  const parts: string[] = [];
  if (draft.resize !== defaults.resize) parts.push(`resize ${draft.resize}`);
  if (draft.dither !== defaults.dither) parts.push(`dither ${draft.dither}`);
  for (const key of TUNE_KEYS) {
    if (!tuneApplicable(key, film.codec)) continue;
    const value = (draft.tune[key] ?? "").trim();
    if (!sameValue(value, defaults.tune[key] ?? "")) parts.push(`${key} ${value || "empty"}`);
  }
  if (draft.x265Extra.trim()) parts.push(draft.x265Extra.trim());
  return parts;
}

/** What the HDR of the source becomes: decided per film, so it is always in the header. */
export function hdrLine(film: Film, draft: Pick<VideoDraft, "bake" | "maxCll">): string {
  if (!film.hasHdr) return "";
  return [
    hdrSummary(film).output,
    film.isP7Fel && (draft.bake ? "FEL baked in" : "FEL dropped"),
    draft.maxCll.trim() && `max CLL ${draft.maxCll.trim().replace(/\s*,\s*/, ", ")}`,
  ]
    .filter(Boolean)
    .join(", ");
}

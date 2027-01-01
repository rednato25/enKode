import { useRef, useState } from "react";
import { LANGUAGE_OPTIONS } from "../data/languages";
import type { Film, SubtitleTrackData } from "../data/types";
import { rebase } from "./rebaseDraft";
import { knownOrigin } from "./subtitleOrigin";
import { hasSdhMarker, setSdhMarker } from "./subtitles";

/** The SDH flag is part of the name, as in the muxed track. */
export interface SubtitleDraft {
  lang: string;
  name: string;
  /** Typed by the user; empty means what the file name says. */
  origin: string;
  default: boolean;
  forced: boolean;
  enabled: boolean;
}

export type SubtitlePatch = Partial<SubtitleDraft> & { sdh?: boolean };

export interface SubtitleForm {
  /** One per track, in film.json order. */
  drafts: SubtitleDraft[];
  /** Track indexes in the order shown. */
  order: number[];
}

export function subtitleDraft(track: SubtitleTrackData): SubtitleDraft {
  return {
    lang: track.lang,
    name: track.name,
    origin: track.origin ?? "",
    default: track.default,
    forced: track.forced,
    enabled: track.enabled,
  };
}

export function subtitleForm(tracks: readonly SubtitleTrackData[]): SubtitleForm {
  return { drafts: tracks.map(subtitleDraft), order: tracks.map((_, index) => index) };
}

/** A name that stays the same when the track moves; repeated files are numbered. */
function trackIds(tracks: readonly SubtitleTrackData[]): string[] {
  const seen = new Map<string, number>();
  return tracks.map((track) => {
    const id = `${track.srcId ?? ""}|${track.file}`;
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return `${id}|${count}`;
  });
}

const isNatural = (order: readonly number[]) => order.every((track, position) => track === position);

/** Moves the user's edits onto the tracks film.json has now, which may be in another order. */
export function rebaseSubtitles(
  form: SubtitleForm,
  base: readonly SubtitleTrackData[],
  next: readonly SubtitleTrackData[],
): SubtitleForm {
  const baseIds = trackIds(base);
  const nextIds = trackIds(next);
  const drafts = next.map((track, index) => {
    const before = baseIds.indexOf(nextIds[index]);
    const saved = subtitleDraft(track);
    return before < 0 ? saved : rebase(form.drafts[before], subtitleDraft(base[before]), saved);
  });
  const wanted = form.order.map((index) => nextIds.indexOf(baseIds[index]));
  const keepOrder = !isNatural(form.order) && next.length === base.length && !wanted.includes(-1);
  return { drafts, order: keepOrder ? wanted : next.map((_, index) => index) };
}

/** The form of the Subtitles tab. `version` changes when the tracks of the film do. */
export function useSubtitleForm(tracks: readonly SubtitleTrackData[]) {
  const [state, setState] = useState(() => ({ tracks, form: subtitleForm(tracks), version: 0 }));
  const key = useRef(JSON.stringify(tracks));
  let current = state;
  const nextKey = JSON.stringify(tracks);
  if (key.current !== nextKey) {
    key.current = nextKey;
    current = { tracks, form: rebaseSubtitles(state.form, state.tracks, tracks), version: state.version + 1 };
    setState(current);
  }
  const setForm = (update: (form: SubtitleForm) => SubtitleForm) =>
    setState((previous) => ({ ...previous, form: update(previous.form) }));
  return { form: current.form, setForm, version: current.version };
}

/** "English" for eng, en or en-US; undefined for an unknown tag. */
function languageName(tag: string): string | undefined {
  const wanted = tag.trim().toLowerCase();
  return LANGUAGE_OPTIONS.find((option) => option.value.toLowerCase() === wanted)?.label;
}

export function patchSubtitle(draft: SubtitleDraft, { sdh, ...patch }: SubtitlePatch): SubtitleDraft {
  const next = { ...draft, ...patch };
  if (patch.lang !== undefined && patch.name === undefined) {
    // A name that only names a language follows it: French, French SDH.
    const plain = setSdhMarker(draft.name, false);
    const label = languageName(patch.lang);
    if (label && (!plain || LANGUAGE_OPTIONS.some((option) => option.label === plain))) next.name = setSdhMarker(label, hasSdhMarker(draft.name));
  }
  if (sdh !== undefined) next.name = setSdhMarker(next.name, sdh);
  return next;
}

export function checkSubtitles(
  tracks: readonly SubtitleTrackData[],
  form: SubtitleForm,
): { errors: string[]; pairs: string[] } {
  const errors: string[] = [];
  const pairs: string[] = [];
  tracks.forEach((track, index) => {
    const draft = form.drafts[index];
    const saved = subtitleDraft(track);
    const add = (key: keyof SubtitleDraft, value: string, before: string) => {
      if (value !== before) pairs.push(`subs.${track.index}.${key}=${value}`);
    };
    if (!draft.lang.trim()) errors.push(`Track ${form.order.indexOf(index) + 1} has no language. Enter one, for example eng.`);
    add("lang", draft.lang.trim(), saved.lang.trim());
    add("name", draft.name.trim(), saved.name.trim());
    add("origin", draft.origin.trim(), saved.origin.trim());
    for (const key of ["default", "forced", "enabled"] as const) add(key, String(draft[key]), String(saved[key]));
  });
  if (!isNatural(form.order)) pairs.push(`subs.order=${form.order.map((index) => tracks[index].index).join(",")}`);
  return { errors, pairs };
}

/** SRT, PGS, ASS, VTT: from the codec, else the file, else the name. */
export function subtitleType(track: SubtitleTrackData): string {
  const codec = (track.codec ?? "").toLowerCase();
  const extension = /\.([a-z0-9]+)$/i.exec(track.file)?.[1]?.toLowerCase() ?? "";
  for (const kind of [codec, extension]) {
    if (kind === "subrip" || kind === "srt") return "SRT";
    if (kind === "ass" || kind === "ssa") return "ASS";
    if (kind === "webvtt" || kind === "vtt") return "VTT";
    if (/pgs|sup$/.test(kind)) return "PGS";
  }
  return track.codec || (/pgs/i.test(track.name) ? "PGS" : "text");
}

/** Where the track is from: what the user typed, else what is known without the user. */
export function subtitleOrigin(track: SubtitleTrackData, draft: SubtitleDraft, film: Pick<Film, "sourcePath">): string {
  return draft.origin.trim() || knownOrigin(track, film);
}

export function matchesSubtitle(track: SubtitleTrackData, draft: SubtitleDraft, query: string, film: Pick<Film, "sourcePath">): boolean {
  const text = [
    draft.name,
    draft.lang,
    track.file,
    subtitleType(track),
    subtitleOrigin(track, draft, film),
    track.srcId === undefined ? "" : `source #${track.srcId}`,
  ];
  return text.join(" ").toLowerCase().includes(query.trim().toLowerCase());
}

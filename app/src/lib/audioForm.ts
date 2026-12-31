import { useRef, useState } from "react";
import type { AudioTrackData, Film } from "../data/types";
import { rebase } from "./rebaseDraft";

export interface AudioDraft {
  engine: string;
  fmt: string;
  bitrate: string;
  downmix: string;
  layout: string;
  mkvName: string;
  lang: string;
  default: boolean;
  commentary: boolean;
  file: string;
  delayMs: string;
}

export interface AudioOutput {
  value: string;
  label: string;
  engine: string;
  fmt: string;
  title: string;
  /** The encoder needs a bitrate. */
  rated: boolean;
}

const output = (label: string, engine: string, fmt: string, title: string, rated = false): AudioOutput => ({
  value: `${engine}:${fmt}`,
  label,
  engine,
  fmt,
  title,
  rated,
});

/** Engine and format as one choice, named after what ends up in the film. */
export const AUDIO_OUTPUTS: AudioOutput[] = [
  output("Copy source", "copy", "", "Keep the source track as it is."),
  output("FLAC", "flac", "flac", "FLAC 16-bit."),
  output("DD+", "deew", "ddp", "Dolby Digital Plus, made with DEE.", true),
  output("DD+ Atmos", "deew", "ddp-atmos", "Dolby Digital Plus with Atmos, made with DEE.", true),
  output("DD", "deew", "dd", "Dolby Digital, made with DEE.", true),
  output("AAC", "deew", "aac", "AAC, made with DEE.", true),
  output("DD+ 3.0/4.0/6.1", "shim", "ddp", "Dolby Digital Plus for 3, 4 or 7 channels (dee_shim).", true),
  output("DD 3.0/4.0", "shim", "dd", "Dolby Digital for 3 or 4 channels (dee_shim).", true),
  output("TrueHD", "deew", "thd", "TrueHD, made with DEE.", true),
  output("TrueHD Atmos", "deew", "thd-atmos", "TrueHD with Atmos, made with DEE.", true),
  output("AC-4", "deew", "ac4", "AC-4, made with DEE.", true),
  output("AC-4 Atmos", "deew", "ac4-atmos", "AC-4 with Atmos, made with DEE.", true),
  output("AC-4 IMS", "deew", "ac4-ims", "AC-4 immersive stereo, made with DEE.", true),
  output("My own file", "manual", "", "enKode does not convert it. Enter the file under Details."),
  output("Leave out", "skip", "", "The track is not converted and not muxed."),
];

const LOSSY = /^(?:DD\+?|AAC|DTS|Opus|MP[23]|Vorbis)(?: Atmos)?$/i;

/**
 * What makes sense for a track, in the order of the list; the rest is under
 * "Other formats". Lossless mono and stereo become FLAC, more channels DD+,
 * a commentary AAC. A lossy source is copied, not converted a second time.
 */
export function usualOutputs(
  track: Pick<AudioTrackData, "src" | "channels">,
  draft: Pick<AudioDraft, "engine" | "fmt" | "commentary">,
): AudioOutput[] {
  const channels = track.channels ?? 2;
  // deew makes 1.0, 2.0, 5.1 and 7.1; dee_shim the layouts between them. 6.1 becomes 5.1, which the trackers know.
  const ddp = SHIM_LAYOUTS[channels] && channels !== 7 ? "shim:ddp" : "deew:ddp";
  const objects = /atmos|dts:x/i.test(track.src);
  const values = [
    "copy:",
    // AAC from DEE is always stereo
    ...(draft.commentary ? [...(channels === 1 ? [] : ["deew:aac"]), ddp] : []),
    ...(!draft.commentary && !LOSSY.test(track.src.trim())
      ? [...(channels <= 2 && track.src !== "DTS-HD HR" ? ["flac:flac"] : []), ...(objects ? ["deew:ddp-atmos"] : []), ddp]
      : []),
    "skip:",
  ];
  const chosen = audioOutput(draft);
  if (chosen && !values.includes(chosen.value)) values.splice(-1, 0, chosen.value);
  return values.flatMap((value) => {
    const item = AUDIO_OUTPUTS.find((candidate) => candidate.value === value);
    return item ? [item.value === "shim:ddp" ? { ...item, label: "DD+" } : item] : [];
  });
}

/** Layouts dee_shim can make, by channel count (engine/audio.py SHIM_CHANNELS). */
export const SHIM_LAYOUTS: Record<number, { value: string; label: string }[]> = {
  3: [
    { value: "2.1", label: "2.1: left, right, LFE" },
    { value: "3.0", label: "3.0: left, right, centre" },
    { value: "3.0-back", label: "3.0: left, right, one surround" },
  ],
  4: [
    { value: "3.1", label: "3.1: left, right, centre, LFE" },
    { value: "4.0", label: "4.0: left, right, centre, one surround" },
    { value: "4.0-quad", label: "4.0 quad: left, right, two surrounds" },
  ],
  7: [{ value: "6.1", label: "6.1" }],
};

export function audioOutput(draft: Pick<AudioDraft, "engine" | "fmt">): AudioOutput | undefined {
  const exact = AUDIO_OUTPUTS.find((item) => item.engine === draft.engine && item.fmt === draft.fmt);
  if (exact) return exact;
  // Older films keep a format next to an engine that has none (copy, skip).
  return AUDIO_OUTPUTS.find((item) => item.engine === draft.engine && !item.fmt);
}

export const AUDIO_NAME_PRESETS = [
  "Original Mix",
  "Original Mono Mix",
  "Original Stereo",
  "2.0 Mix",
  "5.1 Mix",
  "5.1 Surround Remix",
  "Stereo Downmix",
  "Alternate Mix",
];

export function audioDraft(track: AudioTrackData): AudioDraft {
  return {
    engine: track.engine,
    fmt: track.fmt,
    bitrate: String(track.bitrate),
    downmix: track.downmix,
    layout: track.layout,
    mkvName: track.mkvName,
    lang: track.lang,
    default: track.default,
    commentary: track.commentary,
    file: track.file,
    delayMs: String(track.delayMs ?? 0),
  };
}

export interface AudioForm {
  /** One per track, in film.json order. */
  drafts: AudioDraft[];
  /** Track indexes in the order shown in the list and muxed into the film. */
  order: number[];
}

export function audioForm(tracks: readonly AudioTrackData[]): AudioForm {
  return { drafts: tracks.map(audioDraft), order: tracks.map((_, index) => index) };
}

const isNaturalAudioOrder = (order: readonly number[]) => order.every((index, place) => index === place);

/** A track's slot stays with it when the list is reordered; it is what `film audio` writes into `audio/NN.*`. */
const audioIds = (tracks: readonly AudioTrackData[]) => tracks.map((track) => String(track.track));

/** Moves the user's edits and order onto the tracks film.json has now. */
export function rebaseAudioForm(
  form: AudioForm,
  base: readonly AudioTrackData[],
  next: readonly AudioTrackData[],
): AudioForm {
  const baseIds = audioIds(base);
  const nextIds = audioIds(next);
  const drafts = next.map((track, index) => {
    const before = baseIds.indexOf(nextIds[index]);
    const saved = audioDraft(track);
    return before < 0 ? saved : rebase(form.drafts[before], audioDraft(base[before]), saved);
  });
  const wanted = form.order.map((index) => nextIds.indexOf(baseIds[index]));
  const keepOrder = !isNaturalAudioOrder(form.order) && next.length === base.length && !wanted.includes(-1);
  return { drafts, order: keepOrder ? wanted : next.map((_, index) => index) };
}

/** The Audio tab form; `version` changes when the film's audio rows change. */
export function useAudioForm(tracks: readonly AudioTrackData[]) {
  const [state, setState] = useState(() => ({ tracks, form: audioForm(tracks), version: 0 }));
  const key = useRef(JSON.stringify(tracks));
  let current = state;
  const nextKey = JSON.stringify(tracks);
  if (key.current !== nextKey) {
    key.current = nextKey;
    current = { tracks, form: rebaseAudioForm(state.form, state.tracks, tracks), version: state.version + 1 };
    setState(current);
  }
  const setForm = (update: (form: AudioForm) => AudioForm) =>
    setState((previous) => ({ ...previous, form: update(previous.form) }));
  return {
    form: current.form,
    setForm,
    version: current.version,
    discard: () => setForm(() => audioForm(tracks)),
    changedOrder: (() => {
      const order = current.form.order;
      return isNaturalAudioOrder(order) ? null : `audio.order=${order.join(",")}`;
    })(),
  };
}

function channelLabel(channels?: number): string | null {
  if (!channels || channels < 1) return null;
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  return `${channels}.0`;
}

export function suggestedName(track: AudioTrackData): string {
  if (track.commentary) return track.mkvName.trim() || track.title.trim() || "Commentary";
  const sourceName = track.title.split(/\s+\/\s+/)[0]?.trim() ?? "";
  if (/mix|surround|stereo|mono|remix|downmix|original|upmix/i.test(sourceName)) return sourceName;
  if (track.default) return "Original Mix";
  const label = channelLabel(track.channels);
  return label ? `${label} Mix` : "Alternate Mix";
}

/** The engine's built-in rates (engine/audio.py: AUDIO_DEFAULTS_BUILTIN, NARROW_RATES, SECONDARY_RATES, HR_RATES). */
export function suggestedBitrate(
  track: Pick<AudioTrackData, "src" | "channels" | "commentary">,
  fmt: string,
  tier: Film["tier"],
): number {
  const channels = track.channels ?? 2;
  if (fmt === "aac") return track.commentary ? 160 : channels > 2 ? 384 : 256;
  if (fmt.startsWith("ddp")) {
    if (channels === 3) return 320;
    if (channels === 4) return 448;
    if (channels <= 2 && track.commentary) return channels === 1 ? 192 : 256;
    if (channels <= 2 && track.src === "DTS-HD HR") return channels === 1 ? 224 : 256;
  }
  const rate = tier === "compact" ? [256, 768, 1280] : [384, 1024, 1536];
  const wanted = rate[channels <= 2 ? 0 : channels <= 7 ? 1 : 2];
  return fmt === "dd" ? Math.min(640, wanted) : wanted;
}

const UNJUDGED = new Set(["", "und", "zxx", "mis"]);
const baseLanguage = (lang: string) => {
  const base = lang.trim().toLowerCase().split("-")[0];
  return base === "en" ? "eng" : base;
};

/**
 * Rows beyond the usual set: the original language (any number of mixes), one
 * English dub, commentaries. The default track tells the original language.
 * The engine warns about the same tracks before an encode (audio.extra_dubs).
 */
export function extraDubs(drafts: readonly AudioDraft[]): number[] {
  const kept = drafts.flatMap((draft, index) => (draft.engine === "skip" || draft.commentary ? [] : [{ draft, index }]));
  const main = kept.find(({ draft }) => draft.default) ?? kept[0];
  const original = main ? baseLanguage(main.draft.lang) : "";
  if (UNJUDGED.has(original)) return [];
  let english = 0;
  return kept.flatMap(({ draft, index }) => {
    const lang = baseLanguage(draft.lang);
    if (UNJUDGED.has(lang) || lang === original) return [];
    if (lang === "eng") english += 1;
    return lang !== "eng" || english > 1 ? [index] : [];
  });
}

export interface AudioCheck {
  errors: string[];
  notes: string[];
  /** `film set` arguments for what differs from film.json. */
  pairs: string[];
}

export function checkAudioDraft(track: AudioTrackData, draft: AudioDraft): AudioCheck {
  const saved = audioDraft(track);
  const errors: string[] = [];
  const notes: string[] = [];
  const pairs: string[] = [];
  const chosen = audioOutput(draft);
  const bitrate = draft.bitrate.trim();

  if (!chosen) errors.push(`"${draft.engine} ${draft.fmt}" is not a known output. Choose one from the list.`);
  // FLAC, copy and the like have no bitrate field: what was typed there before does not matter.
  const rated = Boolean(chosen?.rated);
  if (rated && !(/^\d+$/.test(bitrate) && Number(bitrate) > 0)) {
    errors.push("Enter the bitrate in kb/s, for example 1024.");
  }
  if (draft.engine === "deew" && draft.fmt === "aac" && track.channels === 1) {
    errors.push("AAC from DEE is always stereo. Choose DD+ or Copy source for this mono track.");
  }
  if (!draft.lang.trim()) errors.push("Enter a language under Details, for example eng.");

  const add = (key: string, value: string, changed: boolean) => {
    if (changed) pairs.push(`audio.${track.index}.${key}=${value}`);
    return changed;
  };
  const text = (key: string, field: "fmt" | "downmix" | "layout" | "mkvName" | "lang" | "file") =>
    add(key, draft[field].trim(), draft[field].trim() !== saved[field].trim());
  const converts = [
    add("engine", draft.engine, draft.engine !== saved.engine),
    text("fmt", "fmt"),
    add("bitrate", String(Number(bitrate)), rated && Number(bitrate) !== Number(saved.bitrate)),
    text("downmix", "downmix"),
    text("layout", "layout"),
  ].some(Boolean);
  text("mkv_name", "mkvName");
  text("lang", "lang");
  add("default", String(draft.default), draft.default !== saved.default);
  add("commentary", String(draft.commentary), draft.commentary !== saved.commentary);
  text("file", "file");
  const rawDelay = draft.delayMs.trim();
  if (!/^[+-]?\d+$/.test(rawDelay)) {
    errors.push("Enter the audio delay in milliseconds, for example 12574 (or 12174 to play it earlier).");
  } else {
    add("delay_ms", String(Number(rawDelay)), Number(rawDelay) !== (track.delayMs ?? 0));
  }

  if (converts && (track.done || track.file)) notes.push("Saving discards the converted file. Run audio again.");
  if (draft.engine === "manual" && !draft.file.trim()) notes.push("Add your file under Details, or mux leaves the track out.");
  if (track.done && !track.file && draft.engine !== "skip" && !draft.file.trim()) {
    notes.push("Marked as done but the file is missing. Run audio again.");
  }
  return { errors, notes, pairs };
}
